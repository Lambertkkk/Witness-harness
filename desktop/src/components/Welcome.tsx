import {
  ArrowUp,
  Bug,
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
  appendAttachments,
  filesToPaths,
} from "./composer/attachments";
import { modelSupportsImages } from "../lib/models";
import { usePluginProviders } from "../lib/pluginProviders";
import { AttachmentChips } from "./composer/AttachmentChips";
import type { FileAttachment } from "../types/harness";
import { useHarness } from "../state/store";
import { usePromptHistory } from "../hooks/usePromptHistory";
import { estimateTokens, formatTokens } from "../lib/format";
import { cn } from "../lib/cn";
import { IconButton } from "../ui/primitives/IconButton";
import { Logo } from "../ui/primitives/Logo";
import { ModelMenuButton, PermissionMenuButton } from "./topbar/ModelPicker";
import { providerOfModel } from "../lib/customModels";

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
export function Welcome() {
  const { state, adapter, dispatch } = useHarness();
  const [value, setValue] = useState("");
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const { push: pushHistory, recall, navIndex } = usePromptHistory();
  const [mentionOpen, setMentionOpen] = useState(false);
  const [menuQuery, setMenuQuery] = useState("");
  const [attachments, setAttachments] = useState<FileAttachment[]>([]);
  const pluginPresets = usePluginProviders();
  const supportsImages = modelSupportsImages(
    state.modelId,
    state.providerId,
    pluginPresets,
  );
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const searchFiles = useCallback(
    (q: string) => adapter.searchFiles?.(q) ?? Promise.resolve([]),
    [adapter],
  );

  const onWelcomeChange = (next: string) => {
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
    setAttachments((prev) => appendAttachments(prev, [file]));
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

  const onPickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    addPaths(filesToPaths(e.target.files ?? []));
    e.target.value = "";
  };

  const dragCountRef = useRef(0);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCountRef.current = 0;
    setDragging(false);
    const paths = filesToPaths(e.dataTransfer.files);
    const text = e.dataTransfer.getData("text/plain");
    if (text && !paths.length) paths.push(text.trim());
    addPaths(paths);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    addPaths(filesToPaths(files));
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
    adapter.sendPrompt(text || "请查看附加文件", attachments);
    pushHistory(text || "请查看附加文件");
    setMentionOpen(false);
    setValue("");
    setAttachments([]);
  };

  const insertMention = () => {
    setValue((v) => {
      if (!v) return "@";
      return v.endsWith("@") || /\s@[\w./-]*$/.test(v) ? v : `${v} @`;
    });
    areaRef.current?.focus();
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

        <h1 className="m-0 mb-6 text-center text-[length:var(--font-size-hero)] font-semibold leading-tight tracking-tight text-[var(--color-primary)]">
          描述你要改的东西，我来动手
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
            "relative rounded-[var(--radius-composer)] border bg-[var(--color-composer)] shadow-[var(--shadow-card)] transition-colors duration-[var(--dur-fast)] focus-within:border-[var(--color-line-strong)]",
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
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                submit();
              }
            }}
            rows={2}
            autoFocus
            aria-label="输入任务"
            placeholder="描述任务，@ 引用文件、文件夹"
            className="block min-h-16 w-full resize-none bg-transparent px-4 pt-4 text-[length:var(--font-size-body)] leading-relaxed text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:outline-none"
          />

          <div className="flex items-center gap-1 px-3 pb-3">
            <IconButton
              label="引用文件"
              icon={Plus}
              className="rounded-full"
              onClick={insertMention}
            />
            <IconButton
              label="附加文件"
              icon={Paperclip}
              className="rounded-full"
              onClick={() => fileInputRef.current?.click()}
            />
            <PermissionMenuButton
              withIcon
              currentId={state.permissionId}
              onSelect={(id) => dispatch({ type: "ui/set_permission", permissionId: id })}
              className="h-8 shrink-0 rounded-full border border-[var(--color-line)] px-2.5 text-[var(--color-secondary)] hover:text-[var(--color-primary)]"
            />

            <span className="ml-auto flex shrink-0 items-center gap-1">
              {tokens > 0 && (
                <span className="mr-1 whitespace-nowrap font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {formatTokens(tokens)} tok
                </span>
              )}
              <ModelMenuButton
                currentId={state.modelId}
                reasoningId={state.reasoningId}
                onReasoningChange={(id) =>
                  dispatch({ type: "ui/set_reasoning", reasoningId: id })
                }
                onSelect={(id) => {
                  dispatch({ type: "ui/set_model", modelId: id });
                  const p = providerOfModel(id);
                  if (p && p !== state.providerId) {
                    dispatch({ type: "ui/set_provider_config", providerId: p, baseURL: "" });
                  }
                }}
                showDefault
                align="end"
                side="top"
                className="h-8 rounded-full px-2"
              />
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="发送"
                title="发送"
                className={cn(
                  "grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors duration-[var(--dur-fast)]",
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
          <span className="ml-auto hidden shrink-0 whitespace-nowrap text-[length:var(--font-size-caption)] text-[var(--color-muted)] sm:block">
            Enter 发送 · Shift+Enter 换行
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
