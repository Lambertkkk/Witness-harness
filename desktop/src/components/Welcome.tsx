import {
  ArrowUp,
  Bug,
  Camera,
  FileText,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Globe,
  Layers,
  Monitor,
  Paperclip,
  Plus,
  Terminal,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { MentionMenu } from "./composer/MentionMenu";
import { toast } from "sonner";
import {
  addAttachmentsGated,
  filesToAttachmentPaths,
  looksLikePath,
} from "./composer/attachments";
import { getProviderBaseURL, modelSupportsImages } from "../lib/models";
import { usePluginProviders } from "../lib/pluginProviders";
import { AttachmentChips } from "./composer/AttachmentChips";
import { VoiceButton } from "./composer/VoiceButton";
import { useVoiceInput } from "../hooks/useVoiceInput";
import type { FileAttachment } from "../types/harness";
import { useHarness } from "../state/store";
import { usePromptHistory } from "../hooks/usePromptHistory";
import { estimateTokens, formatTokens } from "../lib/format";
import { requestScrollToBottom } from "../lib/scrollBridge";
import { cn } from "../lib/cn";
import { IconButton } from "../ui/primitives/IconButton";
import { Logo } from "../ui/primitives/Logo";
import { ModeMenuButton, ModelMenuButton, PermissionMenuButton } from "./topbar/ModelPicker";

/**
 * First-run surface.
 *
 * One visual centre, top to bottom: emblem → one headline → a full-size
 * composer with a single toolbar row → the workspace context line → a row
 * of capability chips → recent projects as plain rows. No marketing copy,
 * no fake thumbnails, no second explanation of what the layout already
 * shows. The dock is hidden while this screen is up (see App), so the
 * composer gets the whole canvas width.
 */
const WELCOME_LINES = [
  "描述你要改的东西，我来动手",
  "把目标说清楚，剩下的交给我",
  "想改什么，直说就行",
  "一句话描述任务，我来拆解执行",
  "代码、文档、脚本——说个目标我来完成",
  "有活儿尽管交代，我来动手",
  "从第一步开始，把事情做完",
  "描述一下你想要的效果，我来把它变成真的",
] as const;

const WELCOME_LINE_KEY = "witness:welcome-line:v1";

/**
 * Next welcome headline: a persisted counter advances on every mount,
 * so consecutive launches cycle through the pool instead of repeating
 * (first launch starts at a random offset). Purely cosmetic rotation;
 * falls back to random when storage is unavailable.
 */
function pickWelcomeLine(): string {
  try {
    const raw = localStorage.getItem(WELCOME_LINE_KEY);
    const prev = raw === null ? NaN : Number(raw);
    const idx = Number.isInteger(prev)
      ? (prev + 1) % WELCOME_LINES.length
      : Math.floor(Math.random() * WELCOME_LINES.length);
    localStorage.setItem(WELCOME_LINE_KEY, String(idx));
    return WELCOME_LINES[idx]!;
  } catch {
    return WELCOME_LINES[Math.floor(Math.random() * WELCOME_LINES.length)]!;
  }
}

export function Welcome() {
  const { state, adapter, dispatch } = useHarness();
  const [value, setValue] = useState("");
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const { push: pushHistory, recall, navIndex, noteEdit } = usePromptHistory();
  const voiceBaseRef = useRef("");
  const {
    phase: voicePhase,
    toggle: toggleVoice,
    stop: stopVoice,
  } = useVoiceInput(
    (spoken) => setValue(voiceBaseRef.current + spoken),
    (partial) => setValue(voiceBaseRef.current + partial),
  );
  const onToggleVoice = () => {
    if (voicePhase === "idle") voiceBaseRef.current = value;
    toggleVoice();
    areaRef.current?.focus();
  };
  const [mentionOpen, setMentionOpen] = useState(false);
  const [menuQuery, setMenuQuery] = useState("");
  const [attachments, setAttachments] = useState<FileAttachment[]>([]);
  const pluginPresets = usePluginProviders();
  const supportsImages = modelSupportsImages(
    state.modelId,
    state.providerId,
    pluginPresets,
  );
  const [welcomeLine] = useState(pickWelcomeLine);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const searchFiles = useCallback(
    (q: string) => adapter.searchFiles?.(q) ?? Promise.resolve([]),
    [adapter],
  );

  const onWelcomeChange = (next: string) => {
    noteEdit(next);
    setValue(next);
    const caret = areaRef.current?.selectionStart ?? next.length;
    const m = /(?:^|\s)@([\w./-]*)$/.exec(next.slice(0, caret));
    if (m) {
      setMenuQuery(m[1]);
      setMentionOpen(true);
    } else {
      setMentionOpen(false);
    }
  };

  const insertMentionFile = (file: string) => {
    const caret = areaRef.current?.selectionStart ?? value.length;
    const upto = value.slice(0, caret);
    const rest = value.slice(caret);
    setValue(upto.replace(/@([\w./-]*)$/, `@${file} `) + rest);
    // Same image gate as picker/drop/paste (see Composer).
    const { next, blockedImages } = addAttachmentsGated(
      attachments,
      [file],
      supportsImages,
    );
    if (blockedImages) {
      toast.error("当前模型不支持图片，请切换支持图片的模型");
    } else {
      setAttachments(next);
    }
    setMentionOpen(false);
    requestAnimationFrame(() => areaRef.current?.focus());
  };

  const tokens = estimateTokens(value);
  const canSend = value.trim().length > 0 || attachments.length > 0;

  const addPaths = (paths: string[]) => {
    const { next, blockedImages } = addAttachmentsGated(attachments, paths, supportsImages);
    if (blockedImages) {
      toast.error("当前模型不支持图片，请切换支持图片的模型");
    }
    setAttachments(next);
  };

  const onPickFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ?? [];
    e.target.value = "";
    const { paths, failed } = await filesToAttachmentPaths(files);
    if (failed) toast.error("有文件无法读取，未能添加");
    addPaths(paths);
  };

  const dragCountRef = useRef(0);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragCountRef.current = 0;
    setDragging(false);
    const { paths, failed } = await filesToAttachmentPaths(e.dataTransfer.files);
    if (failed) toast.error("有文件无法读取，未能添加");
    const text = e.dataTransfer.getData("text/plain");
    if (text && !paths.length && looksLikePath(text)) paths.push(text.trim());
    addPaths(paths);
  };

  const onPaste = async (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    const { paths, failed } = await filesToAttachmentPaths(files);
    if (failed) toast.error("粘贴的图片无法读取，未能添加");
    addPaths(paths);
  };

  // Recent projects come from real session state, not literals.
  const projects = useMemo(() => {
    const byProject = new Map<string, { count: number; last: number; cwd: string }>();
    for (const id of state.order) {
      const s = state.sessions[id];
      if (!s || s.empty || s.archived) continue;
      const prev = byProject.get(s.project);
      byProject.set(s.project, {
        count: (prev?.count ?? 0) + 1,
        last: Math.max(prev?.last ?? 0, s.updatedAt),
        cwd: s.cwd,
      });
    }
    return [...byProject.entries()]
      .sort((a, b) => b[1].last - a[1].last)
      .slice(0, 3)
      .map(([name, meta]) => ({ name, ...meta }));
  }, [state.order, state.sessions]);

  const submit = () => {
    const text = value.trim();
    if (!text && !attachments.length) return;
    if (supportsImages === false && attachments.some((a) => a.kind === "image")) {
      toast.error("当前模型不支持图片，请切换支持图片的模型");
      return;
    }
    // A prompt with only attachments still needs text for the server;
    // the attachment paths ride along in the adapter payload either way.
    stopVoice();
    adapter.sendPrompt(text || "请查看附加文件", attachments);
    requestScrollToBottom();
    // Only real user text enters prompt history — the synthetic
    // placeholder would otherwise be recalled by ↑ and re-sent verbatim.
    if (text) pushHistory(text);
    setMentionOpen(false);
    setValue("");
    setAttachments([]);
  };

  const insertMention = () => {
    // Programmatic setValue never fires onChange, so the @-menu (driven
    // by onWelcomeChange's regex) stayed closed — drive it explicitly.
    const next =
      !value || value.endsWith("@") || /\s@[\w./-]*$/.test(value)
        ? value || "@"
        : `${value} @`;
    onWelcomeChange(next);
    setMenuQuery("");
    setMentionOpen(true);
    areaRef.current?.focus();
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (el) el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const capabilities = [
    { icon: Layers, label: "重构" },
    { icon: Terminal, label: "跑测试" },
    { icon: GitBranch, label: "查改动" },
    { icon: Bug, label: "修 bug" },
    { icon: Globe, label: "读仓库" },
    { icon: FileText, label: "写文档" },
  ];

  return (
    <div className="flex h-full flex-col items-center justify-center overflow-y-auto px-6 py-10">
      <div className="w-full max-w-[var(--welcome-max)] -mt-8">
        {/* emblem: one restrained mark, no mascot, no brand copy */}
        <div className="mb-6 flex justify-center">
          <Logo className="h-11 w-11 text-[var(--color-primary)]" />
        </div>

        <h1 className="welcome-headline m-0 mb-6 text-center text-[length:var(--font-size-hero)] font-semibold leading-tight tracking-tight text-[var(--color-primary)]">
          {welcomeLine}
        </h1>

        {/* composer: textarea + one toolbar row */}
        <div
          onDragEnter={(e) => {
            e.preventDefault();
            dragCountRef.current += 1;
            setDragging(true);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={() => {
            dragCountRef.current = Math.max(0, dragCountRef.current - 1);
            if (!dragCountRef.current) setDragging(false);
          }}
          onDrop={onDrop}
          onPaste={onPaste}
          className={cn(
            "composer-shell relative rounded-[var(--radius-composer)] border bg-[var(--color-composer)] shadow-[var(--shadow-card)] transition-colors duration-[var(--dur-fast)] focus-within:border-[var(--color-line-strong)]",
            dragging
              ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]"
              : "border-[var(--color-line)]",
          )}
        >
          {dragging && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[var(--radius-composer)] border border-dashed border-[var(--color-accent)] bg-[var(--color-accent-soft)]"
            >
              <span className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]">
                释放以添加文件或图片
              </span>
            </div>
          )}
          {mentionOpen && (
            <MentionMenu
              query={menuQuery}
              onSearch={searchFiles}
              onPick={insertMentionFile}
              onClose={() => setMentionOpen(false)}
            />
          )}
          <AttachmentChips
            attachments={attachments}
            cwd={state.activeId ? state.sessions[state.activeId]?.cwd : undefined}
            onRemove={(path) =>
              setAttachments((prev) => prev.filter((x) => x.path !== path))
            }
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            data-testid="welcome-file-input"
            onChange={onPickFiles}
          />
          <textarea
            ref={areaRef}
            value={value}
            onChange={(e) => onWelcomeChange(e.target.value)}
            onKeyDown={(e) => {
              // IME composition owns all keys (candidate arrows/Enter).
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !mentionOpen) {
                const caret = e.currentTarget.selectionStart ?? 0;
                const shouldRecall =
                  e.key === "ArrowDown" ? navIndex !== null : navIndex !== null || caret === 0;
                if (shouldRecall) {
                  const next = recall(e.key === "ArrowUp" ? -1 : 1, value);
                  if (next !== null) {
                    e.preventDefault();
                    setValue(next);
                    return;
                  }
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            autoFocus
            aria-label="输入任务"
            placeholder="描述任务，@ 引用文件、文件夹"
            className="block min-h-16 w-full resize-none bg-transparent px-3 pt-4 text-[length:var(--font-size-body)] leading-relaxed text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:outline-none"
          />

          <div className="flex items-center gap-1.5 px-3 pb-2.5">
            <IconButton
              label="引用文件"
              icon={Plus}
              className="rounded-full"
              style={{ width: 30, height: 30 }}
              onClick={insertMention}
            />
            <IconButton
              label="附加文件"
              icon={Paperclip}
              className="rounded-full"
              style={{ width: 30, height: 30 }}
              onClick={() => fileInputRef.current?.click()}
            />
            <IconButton
              label="区域截图"
              icon={Camera}
              className="rounded-full"
              style={{ width: 30, height: 30 }}
              onClick={() => void window.witness?.screenshotToggle?.()}
            />
            <PermissionMenuButton
              currentId={state.permissionId}
              onSelect={(id) => dispatch({ type: "ui/set_permission", permissionId: id })}
              sandboxId={state.sandboxMode}
              onSandboxSelect={(id) => dispatch({ type: "ui/set_sandbox", sandboxMode: id })}
              className="h-7.5 shrink-0 rounded-full border border-[var(--color-line-strong)] px-3 text-[var(--color-primary)] transition-colors hover:bg-[var(--color-hover)]"
            />
            <ModeMenuButton
              currentId={state.modeId}
              onSelect={(id) => dispatch({ type: "ui/set_mode", modeId: id })}
              className="h-7.5 shrink-0 rounded-full border border-[var(--color-line-strong)] px-3 text-[var(--color-primary)] transition-colors hover:bg-[var(--color-hover)]"
            />

            <span className="ml-auto flex shrink-0 items-center gap-1">
              {tokens > 0 && (
                <span className="mr-1 whitespace-nowrap tabular-nums text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {formatTokens(tokens)} tok
                </span>
              )}
              <ModelMenuButton
                currentId={state.modelId}
                providerId={state.providerId}
                reasoningId={state.reasoningId}
                onReasoningChange={(id) =>
                  dispatch({ type: "ui/set_reasoning", reasoningId: id })
                }
                onSelect={(id, provId) => {
                  dispatch({ type: "ui/set_model", modelId: id });
                  if (provId && provId !== state.providerId) {
                    const plugin = pluginPresets.find((p) => p.id === provId);
                    dispatch({
                      type: "ui/set_provider_config",
                      providerId: provId,
                      baseURL: plugin?.baseURL ?? getProviderBaseURL(provId),
                    });
                  }
                }}
                align="end"
                side="top"
                className="h-7.5 rounded-full px-2.5"
              />
              <VoiceButton phase={voicePhase} onToggle={onToggleVoice} />
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="发送"
                title="发送"
                className={cn(
                  "composer-send grid h-7.5 w-7.5 shrink-0 place-items-center rounded-full transition-colors duration-[var(--dur-fast)]",
                  canSend
                    ? "bg-[var(--color-accent)] text-[var(--color-base)] hover:opacity-90"
                    : "bg-[var(--color-active)] text-[var(--color-secondary)]",
                )}
              >
                <ArrowUp size={16} strokeWidth={2} />
              </button>
            </span>
          </div>
        </div>

        {/* workspace context line */}
        <div className="mt-3 flex items-center gap-4 px-1 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
          <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
            <FolderOpen size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-secondary)]" />
            <span className="truncate">{projects[0]?.name ?? "当前工作区"}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <Monitor size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-secondary)]" />
            本地
          </span>
        </div>

        {/* capability chips */}
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {capabilities.map(({ icon: Icon, label }) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                setValue(`${label}：`);
                areaRef.current?.focus();
              }}
              className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-pill)] border border-[var(--color-line-strong)] bg-transparent px-3.5 text-[length:var(--font-size-meta)] text-[var(--color-primary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
            >
              <Icon size={14} strokeWidth={1.5} />
              {label}
            </button>
          ))}
        </div>

        {/* recent projects: plain rows, no cards, no fake thumbnails */}
        {projects.length > 0 && (
          <div className="mt-10">
            <div className="mb-1 px-2.5 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
              最近项目
            </div>
            <div className="flex flex-col">
              {projects.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => {
                    setValue(`概述 ${p.name} 的结构和主要模块。`);
                    areaRef.current?.focus();
                  }}
                  className="flex h-9 w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
                >
                  <FolderGit2 size={15} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                  <span className="truncate text-[length:var(--font-size-body)] text-[var(--color-primary)]">
                    {p.name}
                  </span>
                  {p.cwd && (
                    <span
                      className="hidden min-w-0 truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)] lg:block"
                      title={p.cwd}
                    >
                      {p.cwd.split(/[\\/]/).at(-1)}
                    </span>
                  )}
                  <span className="ml-auto shrink-0 whitespace-nowrap text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                    {p.count} 个会话
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
