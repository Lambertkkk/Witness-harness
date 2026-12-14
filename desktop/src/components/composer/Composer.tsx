import { Camera, Database, GripVertical, Plus, RotateCcw, Square, ArrowUp, Command, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { estimateTokens, formatElapsed, formatTokens } from "../../lib/format";
import { modLabel } from "../../hooks/useKeyboard";
import { useHarness } from "../../state/store";
import { usePromptHistory } from "../../hooks/usePromptHistory";
import type { FileAttachment } from "../../types/harness";
import { IconButton } from "../../ui/primitives/IconButton";
import { MentionMenu } from "./MentionMenu";
import type { PanelId } from "../workpanel/WorkPanel";

import { toast } from "sonner";
import {
  addAttachmentsGated,
  filesToAttachmentPaths,
  isImagePath,
  looksLikePath,
} from "./attachments";
import { requestScrollToBottom } from "../../lib/scrollBridge";
import { AttachmentChips } from "./AttachmentChips";
import { VoiceButton } from "./VoiceButton";
import { useVoiceInput } from "../../hooks/useVoiceInput";
import { SlashMenu } from "./SlashMenu";
import { SkillMenu } from "./SkillMenu";
import type { SkillSummary } from "../../types/harness";
import { ModeMenuButton, ModelMenuButton, PermissionMenuButton } from "../topbar/ModelPicker";
import { getProviderBaseURL, modelSupportsImages } from "../../lib/models";
import { usePluginProviders } from "../../lib/pluginProviders";

/** One label/value line inside the footer stats popovers. */
function StatRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="shrink-0 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
        {label}
      </dt>
      <dd
        className={cn(
          "m-0 tabular-nums text-[length:var(--font-size-meta)]",
          strong ? "text-[var(--color-primary)]" : "text-[var(--color-secondary)]",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export function Composer({
  onOpenPanel,
  onOpenSettings,
}: {
  onOpenPanel?: (panel: PanelId) => void;
  onOpenSettings?: () => void;
}) {
  const { state, adapter, dispatch } = useHarness();
  const [value, setValue] = useState("");
  const [attachments, setAttachments] = useState<FileAttachment[]>([]);
  // Image intake gate: known text-only models refuse image attachments
  // here (DSH's image.modelUnsupported posture) instead of the model
  // later guessing at a bare file path. Unknown capability passes.
  const pluginPresets = usePluginProviders();
  const supportsImages = modelSupportsImages(
    state.modelId,
    state.providerId,
    pluginPresets,
  );
  const [menu, setMenu] = useState<null | "mention" | "slash" | "skill">(null);
  const [skillList, setSkillList] = useState<SkillSummary[]>([]);
  const [menuQuery, setMenuQuery] = useState("");
  const [dragging, setDragging] = useState(false);
  const [statsOpen, setStatsOpen] = useState<null | "activity" | "usage">(null);
  const statsRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { push: pushHistory, recall, navIndex, noteEdit } = usePromptHistory();
  // Dictation: spoken text anchors to whatever was already typed.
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

  const running = state.runStartedAt !== null;
  const connected = state.connection === "open";

  // Messages sent while a turn runs wait in the server queue and
  // execute after it ends; mirror them here as pending rows above
  // the composer (text + attachment count) until the run settles.
  const [queued, setQueued] = useState<
    Array<{ id: number; text: string; attachments: FileAttachment[] }>
  >([]);
  const queuedIdRef = useRef(0);
  const prevRunningRef = useRef(running);
  useEffect(() => {
    const was = prevRunningRef.current;
    prevRunningRef.current = running;
    if (was && !running) setQueued([]);
  }, [running]);
  useEffect(() => {
    setQueued([]);
  }, [state.activeId]);

  // Stats popover closes on Escape or a pointerdown outside it (DSH-style).
  useEffect(() => {
    if (!statsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setStatsOpen(null);
    };
    const onPointer = (e: PointerEvent) => {
      if (statsRef.current && !statsRef.current.contains(e.target as Node)) {
        setStatsOpen(null);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [statsOpen]);

  // Tick once a second while running so the footer elapsed time advances.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);

  // Attachments belong to this session's compose context only:
  // switching sessions must not carry relative paths into another
  // workspace (they'd resolve against the wrong root).
  useEffect(() => {
    setAttachments([]);
    sentPathsRef.current = [];
  }, [state.activeId]);

  // Belt-and-braces cleanup: paths sent with the last prompt are
  // dropped when the turn settles, even if a send path left them in
  // state (the chip visibly lingering after the answer was the bug).
  const sentPathsRef = useRef<string[]>([]);
  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (running) {
      wasRunningRef.current = true;
      return;
    }
    if (wasRunningRef.current) {
      wasRunningRef.current = false;
      const sent = sentPathsRef.current;
      if (sent.length) {
        setAttachments((prev) => prev.filter((a) => !sent.includes(a.path)));
        sentPathsRef.current = [];
      }
    }
  }, [running]);

  const searchFiles = useCallback(
    (q: string) => adapter.searchFiles?.(q) ?? Promise.resolve([]),
    [adapter],
  );

  const loadSkills = useCallback(() => {
    return (
      adapter
        .listSkills?.()
        .then((list) => setSkillList(list.filter((s) => s.enabled)))
        .catch(() => undefined) ?? Promise.resolve()
    );
  }, [adapter]);

  const submit = useCallback(() => {
    const text = value.trim();
    // While running, sending queues a follow-up turn (server-side queue).
    // Attachment-only sends are allowed (Welcome does the same); the
    // old empty-text early return left the chip stuck in the box.
    if ((!text && attachments.length === 0) || !connected) return;
    if (supportsImages === false && attachments.some((a) => a.kind === "image")) {
      toast.error("当前模型不支持图片，请切换支持图片的模型");
      return;
    }
    const annEntries = Object.entries(state.annotations).filter(([, notes]) => notes.length);
    const annBlock = annEntries.length
      ? `\n\n对以下文件的批注：\n${annEntries.flatMap(([p, notes]) =>
          notes.map((n) => `- ${p}${n.line !== undefined ? `:L${n.line}` : ""}: ${n.text}`),
        ).join("\n")}`
      : "";
    stopVoice();
    // Explicit $skill mentions in the text: the server validates them
    // against the enabled set, so unknown $tokens are harmless here.
    const skillPicks = [
      ...new Set(
        (text.match(/\$([\w-]+)/g) ?? []).map((t) => t.slice(1)),
      ),
    ].slice(0, 4);
    sentPathsRef.current = attachments.map((a) => a.path);
    if (running) {
      setQueued((q) => [
        ...q,
        {
          id: ++queuedIdRef.current,
          text: text || "请查看附加文件",
          attachments,
        },
      ]);
    }
    adapter.sendPrompt((text || "请查看附加文件") + annBlock, attachments, {
      skills: skillPicks,
    });
    requestScrollToBottom();
    if (annEntries.length) dispatch({ type: "ui/clear_annotations" });
    pushHistory(text);
    setValue("");
    setAttachments([]);
    setMenu(null);
  }, [value, attachments, connected, adapter, state.annotations, dispatch, supportsImages, stopVoice, running]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // IME composition owns every key first (candidate arrows/Enter
    // confirm text, never recall history or submit).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (menu) {
      // Menus own arrows/Escape while open. Enter/Tab are NOT
      // swallowed here: a menu with a selection consumes them in its
      // capture handler (stopPropagation), an empty menu lets the
      // keypress fall through so Enter still sends.
      if (["ArrowUp", "ArrowDown", "Escape"].includes(e.key)) return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const caret = areaRef.current?.selectionStart ?? 0;
      const shouldRecall =
        e.key === "ArrowDown" ? navIndex !== null : navIndex !== null || caret === 0;
      if (shouldRecall) {
        const next = recall(e.key === "ArrowUp" ? -1 : 1, value);
        if (next !== null) {
          e.preventDefault();
          setValue(next);
          requestAnimationFrame(() => areaRef.current?.focus());
          return;
        }
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  };

  const onChange = (next: string) => {
    noteEdit(next);
    setValue(next);
    const caret = areaRef.current?.selectionStart ?? next.length;
    const upto = next.slice(0, caret);
    const mention = /(?:^|\s)@([\w./-]*)$/.exec(upto);
    const skill = /(?:^|\s)\$([\w-]*)$/.exec(upto);
    const slash = /^\/([\w-]*)$/.exec(upto);
    if (mention) {
      setMenu("mention");
      setMenuQuery(mention[1]);
    } else if (skill) {
      setMenu("skill");
      setMenuQuery(skill[1]);
      void loadSkills();
    } else if (slash) {
      setMenu("slash");
      setMenuQuery(slash[1]);
    } else {
      setMenu(null);
    }
  };

  const insertMention = (file: string) => {
    const caret = areaRef.current?.selectionStart ?? value.length;
    const upto = value.slice(0, caret);
    const rest = value.slice(caret);
    const replaced = upto.replace(/@([\w./-]*)$/, `@${file} `);
    const next = replaced + rest;
    setValue(next);
    // Same image gate as picker/drop/paste: an @-mentioned image on a
    // text-only model is refused here with a toast instead of being
    // queued and then blocking the whole submit (or silently dropped).
    const { next: gated, blockedImages } = addAttachmentsGated(
      attachments,
      [file],
      supportsImages,
    );
    if (blockedImages) {
      toast.error("当前模型不支持图片，请切换支持图片的模型");
    } else {
      setAttachments(gated);
    }
    setMenu(null);
    requestAnimationFrame(() => areaRef.current?.focus());
  };

  const insertSkill = (name: string) => {
    const caret = areaRef.current?.selectionStart ?? value.length;
    const upto = value.slice(0, caret);
    const rest = value.slice(caret);
    const replaced = upto.replace(/\$([\w-]*)$/, `$${name} `);
    setValue(replaced + rest);
    setMenu(null);
    requestAnimationFrame(() => areaRef.current?.focus());
  };

  /** Slash commands execute locally where the shell owns the action. */
  const runSlashCommand = (name: string) => {
    setMenu(null);
    switch (name) {
      case "clear":
        dispatch({ type: "ui/clear_nodes" });
        setValue("");
        break;
      case "diff":
        adapter.refreshDiff();
        onOpenPanel?.("changes");
        setValue("");
        break;
      case "terminal":
        onOpenPanel?.("terminal");
        setValue("");
        break;
      case "plugins":
        onOpenPanel?.("plugins");
        setValue("");
        break;
      case "mcp":
        onOpenPanel?.("mcp");
        setValue("");
        break;
      case "settings":
        onOpenSettings?.();
        setValue("");
        break;
      default:
        setValue((v) => `/${name} ` + v.replace(/^\/[\w-]*\s?/, ""));
    }
    requestAnimationFrame(() => areaRef.current?.focus());
  };

  const addPaths = (paths: string[]) => {
    // Functional update: pickers await file reads first, and an
    // @-mention during that await must not be clobbered by the
    // stale `attachments` captured in this closure.
    const blockedImages =
      supportsImages === false && paths.some((p) => isImagePath(p));
    if (blockedImages) {
      toast.error("当前模型不支持图片，请切换支持图片的模型");
    }
    setAttachments((prev) => addAttachmentsGated(prev, paths, supportsImages).next);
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

  // Paste images/files straight from the clipboard (screenshots included).
  // Pasted Files have no on-disk path; filesToAttachmentPaths writes
  // their bytes to a real file so the image actually reaches the server.
  const onPaste = async (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (!files.length) return;
    e.preventDefault();
    const { paths, failed } = await filesToAttachmentPaths(files);
    if (failed) toast.error("粘贴的图片无法读取，未能添加");
    addPaths(paths);
  };

  const tokens = estimateTokens(value);

  return (
    <div className="shrink-0 px-4 pb-2 pt-2">
      {queued.length > 0 && (
        <div className="mx-auto mb-2 flex w-full max-w-[var(--transcript-max)] flex-col gap-1.5">
          {queued.map((q) => (
            <div
              key={q.id}
              className="flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-2.5 py-1.5"
            >
              <GripVertical
                size={12}
                strokeWidth={1.5}
                aria-hidden
                className="shrink-0 text-[var(--color-muted)]"
              />
              <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] text-[var(--color-secondary)]">
                {q.text}
              </span>
              {q.attachments.length > 0 && (
                <span className="shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  添加 {q.attachments.length} 个附件
                </span>
              )}
              <span className="shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                等待中
              </span>
            </div>
          ))}
        </div>
      )}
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
          "composer-shell relative mx-auto w-full max-w-[var(--transcript-max)] rounded-[var(--radius-composer)] border bg-[var(--color-composer)] shadow-[var(--shadow-card)]",
          "transition-colors duration-[var(--dur-fast)] focus-within:border-[var(--color-line-strong)]",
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
        {menu === "mention" && (
          <MentionMenu
            query={menuQuery}
            onSearch={searchFiles}
            onPick={insertMention}
            onClose={() => setMenu(null)}
          />
        )}
        {menu === "slash" && (
          <SlashMenu query={menuQuery} onPick={runSlashCommand} onClose={() => setMenu(null)} />
        )}
        {menu === "skill" && (
          <SkillMenu
            query={menuQuery}
            skills={skillList}
            onPick={insertSkill}
            onClose={() => setMenu(null)}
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
          data-testid="composer-file-input"
          onChange={onPickFiles}
        />

        <textarea
          ref={areaRef}
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder={running ? "运行中，可继续输入（将在下一轮执行）" : "描述任务，按 ↑ 调出历史记录"}
          aria-label="输入任务"
          className={cn(
            "block w-full resize-none bg-transparent px-3 py-2 text-[length:var(--font-size-body)] leading-relaxed",
            "text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:outline-none",
          )}
          style={{ minHeight: 34, maxHeight: 200, fieldSizing: "content" } as React.CSSProperties}
        />

        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5">
          <IconButton
            label="附加文件"
            icon={Plus}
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

          <span className="tabular-nums text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            {tokens > 0 ? `${formatTokens(tokens)} tok` : ""}
          </span>

          {/* Right cluster: model (name + reasoning) like the reference
              composer, then the always-present send button; while running a
              stop button sits beside it and sending queues as a follow-up. */}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <VoiceButton phase={voicePhase} onToggle={onToggleVoice} />

            <ModelMenuButton
              currentId={state.modelId}
              providerId={state.providerId}
              reasoningId={state.reasoningId}
              onReasoningChange={(id) => dispatch({ type: "ui/set_reasoning", reasoningId: id })}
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

            {running && (
              <button
                type="button"
                onClick={() => adapter.cancel()}
                aria-label="中断运行"
                title="中断运行"
                className="grid h-7.5 w-7.5 shrink-0 place-items-center rounded-full bg-[var(--color-active)] text-[var(--color-primary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
              >
                <Square size={11} className="fill-current" />
              </button>
            )}

            <button
              type="button"
              onClick={submit}
              disabled={!(value.trim() || attachments.length > 0) || !connected}
              aria-label="发送"
              title={connected ? "发送" : "未连接，发送不可用"}
              className={cn(
                "composer-send grid h-7.5 w-7.5 shrink-0 place-items-center rounded-full transition-all duration-[var(--dur-fast)]",
                (value.trim() || attachments.length > 0) && connected
                  ? "bg-[var(--color-accent)] text-[var(--color-base)] shadow-[var(--shadow-card)] hover:opacity-90"
                  : "bg-[var(--color-active)] text-[var(--color-muted)]",
              )}
            >
              <ArrowUp size={16} strokeWidth={2} />
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto mt-2 flex w-full max-w-[var(--transcript-max)] min-w-0 items-center gap-3 overflow-hidden px-1 text-[length:var(--font-size-caption)] text-[var(--color-secondary)]">
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <Command
            size={12}
            strokeWidth={1.5}
            aria-hidden
            className="shrink-0 text-[var(--color-muted)]"
          />
          {modLabel}K 命令面板
        </span>
        {!connected && <span className="text-[var(--color-warning)]">未连接</span>}
        {running && state.runStartedAt && (
          <span className="tabular-nums">
            运行中 {formatElapsed(state.runStartedAt, Date.now())}
          </span>
        )}
        {(() => {
          const s = state.activeId ? state.sessions[state.activeId] : undefined;
          const total = (s?.tokensIn ?? 0) + (s?.tokensOut ?? 0);
          if (!state.lastUsage && total === 0) return null;
          const turns = state.nodes.filter((n) => n.kind === "user").length;
          const steps = state.nodes.filter((n) => n.kind === "tool").length;
          const cacheRate =
            s && s.tokensIn > 0 ? Math.round((s.tokensCached / s.tokensIn) * 100) : 0;
          const exact = (n: number) => n.toLocaleString("en-US");
          // DSH-style compact totals: 798M / 798k, no forced decimal.
          const compact = (n: number) =>
            n >= 1_000_000
              ? `${Math.round(n / 1_000_000)}M`
              : n >= 100_000
                ? `${Math.round(n / 1000)}k`
                : formatTokens(n);
          const statBtn =
            "flex items-center gap-1.5 rounded-[var(--radius-chip)] px-1 py-0.5 text-[length:var(--font-size-caption)] text-[var(--color-secondary)] transition-colors duration-[var(--dur-fast)] hover:text-[var(--color-primary)]";
          return (
            <div ref={statsRef} className="relative ml-auto hidden shrink-0 md:block">
              <div className="flex items-center gap-4 whitespace-nowrap">
                <button
                  type="button"
                  data-composer-stat="activity"
                  aria-expanded={statsOpen === "activity"}
                  aria-haspopup="dialog"
                  title="会话统计"
                  className={statBtn}
                  onClick={() => setStatsOpen((v) => (v === "activity" ? null : "activity"))}
                >
                  <RotateCcw
                    size={12}
                    strokeWidth={1.5}
                    aria-hidden
                    className="shrink-0 text-[var(--color-muted)]"
                  />
                  <span className="tabular-nums">
                    {turns} 轮 {steps} 步
                  </span>
                  {state.lastUsage && (
                    <>
                      <span aria-hidden className="text-[var(--color-muted)]">·</span>
                      <span className="tabular-nums">
                        {Math.round(state.lastUsage.speed)} tok/s
                      </span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  data-composer-stat="usage"
                  aria-expanded={statsOpen === "usage"}
                  aria-haspopup="dialog"
                  title="Token 用量"
                  className={statBtn}
                  onClick={() => setStatsOpen((v) => (v === "usage" ? null : "usage"))}
                >
                  <Database
                    size={12}
                    strokeWidth={1.5}
                    aria-hidden
                    className="shrink-0 text-[var(--color-muted)]"
                  />
                  <span className="tabular-nums">{compact(total)} tok</span>
                  <span aria-hidden className="text-[var(--color-muted)]">·</span>
                  <span>缓存命中</span>
                  <span className="tabular-nums">{cacheRate}%</span>
                </button>
              </div>

              {statsOpen && (
                <div
                  role="dialog"
                  aria-label={statsOpen === "activity" ? "会话统计" : "Token 用量"}
                  className="absolute bottom-full right-0 z-30 mb-2 w-72 rounded-[var(--radius-card)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] p-3 shadow-[var(--shadow-menu)]"
                >
                  <div className="flex items-center">
                    <p className="m-0 flex-1 text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
                      {statsOpen === "activity" ? "会话统计" : "Token 用量"}
                    </p>
                    <button
                      type="button"
                      aria-label="关闭统计"
                      onClick={() => setStatsOpen(null)}
                      className="grid h-6 w-6 place-items-center rounded-[var(--radius-chip)] text-[var(--color-muted)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
                    >
                      <X size={13} strokeWidth={1.5} />
                    </button>
                  </div>
                  {statsOpen === "activity" ? (
                    <dl className="m-0 mt-2 flex flex-col gap-1.5">
                      <StatRow label="轮次与步数" value={`${turns} 轮 ${steps} 步`} />
                      <StatRow
                        label="输出速度（TPS）"
                        value={state.lastUsage ? `${Math.round(state.lastUsage.speed)} tok/s` : "—"}
                      />
                      <StatRow
                        label="首 token 延迟（TTFT）"
                        value={
                          typeof state.lastUsage?.ttft === "number"
                            ? `${(state.lastUsage.ttft / 1000).toFixed(1)}s`
                            : "—"
                        }
                      />
                      {state.lastUsage && (
                        <StatRow
                          label="本轮输入 / 输出"
                          value={`↓ ${exact(state.lastUsage.input)} · ↑ ${exact(state.lastUsage.output)}`}
                        />
                      )}
                    </dl>
                  ) : (
                    <dl className="m-0 mt-2 flex flex-col gap-1.5">
                      <StatRow label="累计输入" value={exact(s?.tokensIn ?? 0)} />
                      <StatRow label="累计输出" value={exact(s?.tokensOut ?? 0)} />
                      <StatRow label="缓存读取（累计）" value={exact(s?.tokensCached ?? 0)} />
                      <StatRow label="总计" value={`${exact(total)} tok`} strong />
                      <StatRow label="缓存命中率" value={`${cacheRate}%`} />
                      {(s?.tokensCached ?? 0) === 0 && total > 10000 && (
                        <p className="m-0 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
                          累计输入已较多但缓存恒为 0：当前网关（如 WorkBuddy）可能不回传缓存统计，此处 0% 不代表实际未命中。Trae/直连 DeepSeek 路由历史上可达 85%+。
                        </p>
                      )}
                    </dl>
                  )}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
}

