import { CornerDownLeft, Paperclip, Square, ArrowUp, Command } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { estimateTokens, formatTokens } from "../../lib/format";
import { modLabel } from "../../hooks/useKeyboard";
import { useHarness } from "../../state/store";
import { usePromptHistory } from "../../hooks/usePromptHistory";
import type { FileAttachment } from "../../types/harness";
import { IconButton } from "../../ui/primitives/IconButton";
import { MentionMenu } from "./MentionMenu";
import type { PanelId } from "../workpanel/WorkPanel";

/** Real filesystem path for a picked/dropped file (Electron webUtils first). */
function resolveFilePath(file: File): string {
  const legacy = (file as File & { path?: string }).path;
  if (legacy) return legacy;
  try {
    return window.witness?.getPathForFile?.(file) || file.name;
  } catch {
    return file.name;
  }
}
import { SlashMenu } from "./SlashMenu";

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
  const [menu, setMenu] = useState<null | "mention" | "slash">(null);
  const [menuQuery, setMenuQuery] = useState("");
  const [dragging, setDragging] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { push: pushHistory, recall, navIndex } = usePromptHistory();

  const running = state.runStartedAt !== null;
  const connected = state.connection === "open";

  const searchFiles = useCallback(
    (q: string) => adapter.searchFiles?.(q) ?? Promise.resolve([]),
    [adapter],
  );

  const submit = useCallback(() => {
    const text = value.trim();
    // While running, sending queues a follow-up turn (server-side queue).
    if (!text || !connected) return;
    adapter.sendPrompt(text, attachments);
    pushHistory(text);
    setValue("");
    setAttachments([]);
    setMenu(null);
  }, [value, attachments, running, connected, adapter]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu) {
      // Menus own Enter/arrows while open.
      if (["Enter", "ArrowUp", "ArrowDown", "Escape", "Tab"].includes(e.key)) return;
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
      // IME safety: never submit while a composition is being confirmed.
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      submit();
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  };

  const onChange = (next: string) => {
    setValue(next);
    const caret = areaRef.current?.selectionStart ?? next.length;
    const upto = next.slice(0, caret);
    const mention = /(?:^|\s)@([\w./-]*)$/.exec(upto);
    const slash = /^\/([\w-]*)$/.exec(upto);
    if (mention) {
      setMenu("mention");
      setMenuQuery(mention[1]);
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
    setAttachments((prev) =>
      prev.some((a) => a.path === file)
        ? prev
        : [
            ...prev,
            {
              path: file,
              name: file.split("/").at(-1) ?? file,
              kind: "file" as const,
            },
          ],
    );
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
    const clean = paths.map((p) => p.trim()).filter(Boolean);
    if (!clean.length) return;
    setAttachments((prev) => [
      ...prev,
      ...clean.map((p) => ({
        path: p,
        name: p.split(/[\\/]/).at(-1) ?? p,
        kind: "file" as const,
      })),
    ]);
  };

  const onPickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    addPaths(Array.from(e.target.files ?? []).map(resolveFilePath));
    e.target.value = "";
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const paths: string[] = [];
    for (const file of Array.from(e.dataTransfer.files)) {
      paths.push(resolveFilePath(file));
    }
    const text = e.dataTransfer.getData("text/plain");
    if (text && !paths.length) paths.push(text.trim());
    addPaths(paths);
  };

  const tokens = estimateTokens(value);

  return (
    <div className="shrink-0 px-4 pb-2 pt-2">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          "relative mx-auto w-full max-w-[var(--transcript-max)] rounded-[var(--radius-composer)] border bg-[var(--color-composer)] shadow-[var(--shadow-card)]",
          "transition-colors duration-[var(--dur-fast)]",
          dragging
            ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)]"
            : "border-[var(--color-line)]",
        )}
      >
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

        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1 px-2.5 pt-2">
            {attachments.map((a) => (
              <span
                key={a.path}
                className="inline-flex items-center gap-1 rounded-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-1.5 py-0.5 font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]"
              >
                @{a.name}
                <button
                  type="button"
                  aria-label={`移除 ${a.name}`}
                  onClick={() =>
                    setAttachments((prev) => prev.filter((x) => x.path !== a.path))
                  }
                  className="text-[var(--color-muted)] hover:text-[var(--color-danger)]"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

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
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder={running ? "运行中，可继续输入下一轮" : "描述任务，按 ↑ 调出历史记录"}
          aria-label="输入任务"
          className={cn(
            "block w-full resize-none bg-transparent px-3 py-2.5 text-[length:var(--font-size-body)] leading-relaxed",
            "text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:outline-none",
          )}
          style={{ minHeight: 44, maxHeight: 200, fieldSizing: "content" } as React.CSSProperties}
        />

        <div className="flex items-center gap-1.5 px-2 pb-2">
          <IconButton
            label="附加文件"
            icon={Paperclip}
            className="rounded-full"
            onClick={() => fileInputRef.current?.click()}
          />

          <span className="font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            {tokens > 0 ? `${formatTokens(tokens)} tok` : ""}
          </span>

          {/* Right cluster: the send button is ALWAYS present at the far
              right; while running a stop button sits beside it and sending
              queues as a follow-up (the server holds a follow queue). */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="hidden shrink-0 items-center gap-1 whitespace-nowrap text-[length:var(--font-size-caption)] text-[var(--color-muted)] xl:flex">
              <CornerDownLeft size={10} />
              <span>发送</span>
              <span className="opacity-40">·</span>
              <span>Shift</span>
              <CornerDownLeft size={10} />
              <span>换行</span>
            </span>

            {running && (
              <button
                type="button"
                onClick={() => adapter.cancel()}
                aria-label="中断运行"
                title="中断运行"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--color-active)] text-[var(--color-primary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
              >
                <Square size={11} className="fill-current" />
              </button>
            )}

            <button
              type="button"
              onClick={submit}
              disabled={!value.trim() || !connected}
              aria-label="发送"
              title="发送"
              className={cn(
                "grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors duration-[var(--dur-fast)]",
                value.trim() && connected
                  ? "bg-[var(--color-accent)] text-[var(--color-base)] hover:opacity-90"
                  : "bg-[var(--color-active)] text-[var(--color-secondary)]",
              )}
            >
              <ArrowUp size={16} strokeWidth={2} />
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto mt-1.5 flex w-full max-w-[var(--transcript-max)] items-center gap-3 px-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
        <span className="flex items-center gap-1">
          <Command size={9} />
          {modLabel}K 命令面板
        </span>
        {!connected && <span className="text-[var(--color-warning)]">未连接</span>}
      </div>
    </div>
  );
}

