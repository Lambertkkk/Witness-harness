import {
  Check,
  ChevronDown,
  LoaderCircle,
  Play,
  Send,
  Terminal,
  X,
} from "lucide-react";
import { memo, useEffect, useState } from "react";
import { toast } from "sonner";
import { cn } from "../../lib/cn";
import { basename, formatDuration } from "../../lib/format";
import type { ToolNode } from "../../types/harness";
import { useHarness } from "../../state/store";
import { Button } from "../../ui/primitives/Button";
import { CopyAction } from "../../ui/composites/ActionCluster";

/**
 * On-demand terminal card for bash / run_script calls — shown only
 * when the user expands the tool row (the collapsed row stays the
 * quiet one-liner it always was). Modeled on the reference client's
 * in-conversation terminal run: titled header, the command in its
 * own inset box, a shell/project meta row, an output preview, and
 * footer actions. Two actions close the loop with the real
 * terminal + conversation:
 *  - 在终端运行：re-run the command in a real PTY (dock/bottom
 *    terminal opens) so the user can watch/interact with it live;
 *  - 将结果发回对话：send command + captured output back as the
 *    next user turn so the model keeps working from what the
 *    terminal actually printed.
 */

function parseArgs(args: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(args) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

const SEND_BACK_CAP = 12_000;

export const TerminalRunCard = memo(function TerminalRunCard({
  node,
}: {
  node: ToolNode;
}) {
  const { state, dispatch, adapter } = useHarness();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (node.status !== "running") return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [node.status]);

  const parsed = parseArgs(node.args);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const isScript = node.name === "run_script";
  const command = isScript
    ? str(parsed?.["code"])
    : str(parsed?.["command"]) || node.args;
  const cwdArg = str(parsed?.["cwd"]);
  const sessionCwd = state.activeId ? state.sessions[state.activeId]?.cwd : undefined;
  const project = basename(cwdArg || sessionCwd || "") || "当前项目";
  const shellLabel = isScript
    ? str(parsed?.["language"]) === "py"
      ? "python"
      : "node"
    : navigator.platform.toLowerCase().includes("win")
      ? "pwsh"
      : "shell";

  const output = node.output || node.summary || "";
  const outputLines = output ? output.split(/\r?\n/) : [];
  const previewLines = outputLines.slice(-6);
  const title = isScript
    ? `运行脚本（${shellLabel}）`
    : (command.split(/\r?\n/)[0] ?? "").trim() || "终端命令";

  const statusLabel =
    node.status === "running"
      ? `运行中 ${formatDuration(Math.max(0, now - node.at))}`
      : node.status === "failed"
        ? "失败"
        : node.status === "aborted"
          ? "已中断"
          : node.durationMs
            ? `已完成 · ${formatDuration(node.durationMs)}`
            : "已完成";

  const runInTerminal = async () => {
    if (!command.trim()) return;
    const id = await adapter.createTerminal?.().catch(() => null);
    dispatch({ type: "ui/request_terminal_open" });
    if (!id) {
      toast.error("创建终端失败");
      return;
    }
    adapter.terminalInput?.(id, `${command}\r\n`);
  };

  const sendBackToConversation = () => {
    if (!output.trim()) {
      toast.info("暂无可发送的输出");
      return;
    }
    const clipped =
      output.length > SEND_BACK_CAP
        ? `（输出过长，仅保留尾部 ${SEND_BACK_CAP} 字符）\n${output.slice(-SEND_BACK_CAP)}`
        : output;
    const text = [
      "把这段终端结果发回对话，请基于它继续处理：",
      "",
      `$ ${command}`,
      "",
      clipped,
      "",
      `状态：${statusLabel}`,
    ].join("\n");
    adapter.sendPrompt?.(text, []);
    toast.success("已将终端结果发回对话");
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-[var(--radius-card)] border border-[var(--color-line)] bg-[var(--color-elevated)] p-3">
      {/* header: icon · title · status */}
      <div className="flex items-center gap-2">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-canvas)]">
          <Terminal size={13} strokeWidth={1.5} aria-hidden className="text-[var(--color-secondary)]" />
        </span>
        <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]" title={title}>
          {title}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-[length:var(--font-size-caption)] tabular-nums">
          {node.status === "running" ? (
            <>
              <LoaderCircle size={12} strokeWidth={1.5} aria-hidden className="animate-spin text-[var(--color-accent)]" />
              <span className="text-[var(--color-accent)]">{statusLabel}</span>
            </>
          ) : node.status === "failed" ? (
            <>
              <X size={12} strokeWidth={1.5} aria-hidden className="text-[var(--color-del)]" />
              <span className="text-[var(--color-del)]">{statusLabel}</span>
            </>
          ) : node.status === "aborted" ? (
            <span className="text-[var(--color-muted)]">{statusLabel}</span>
          ) : (
            <>
              <Check size={12} strokeWidth={1.5} aria-hidden className="text-[var(--color-muted)]" />
              <span className="text-[var(--color-muted)]">{statusLabel}</span>
            </>
          )}
        </span>
      </div>

      {/* command box */}
      <div className="flex items-start gap-1.5 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-2.5 py-2">
        <pre className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-primary)]">
          {command || "（无命令）"}
        </pre>
        <CopyAction text={command} label="复制命令" />
      </div>

      {/* meta row: shell chip · project · details toggle */}
      <div className="flex items-center gap-2">
        <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1.5 py-0.5 font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]">
          {shellLabel}
        </span>
        <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          当前项目 · {project}
        </span>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex shrink-0 items-center gap-0.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
        >
          {open ? "收起详情" : "查看详情"}
          <ChevronDown
            size={12}
            strokeWidth={1.5}
            aria-hidden
            className={cn("transition-transform duration-[var(--dur-fast)]", open && "rotate-180")}
          />
        </button>
      </div>

      {/* output preview */}
      <div className="overflow-hidden rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)]">
        {output ? (
          <pre
            className={cn(
              "m-0 whitespace-pre-wrap break-words px-2.5 py-2 font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-secondary)]",
              open ? "max-h-64 overflow-auto" : "max-h-28 overflow-hidden",
            )}
          >
            {(open ? output : previewLines.join("\n")) || "（无输出）"}
          </pre>
        ) : (
          <p className="m-0 px-2.5 py-2 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            {node.status === "running" ? "命令运行中，输出将在完成后显示在这里…" : "（无输出）"}
          </p>
        )}
      </div>

      {/* footer actions */}
      <div className="flex items-center gap-2 border-t border-[var(--color-line)] pt-2.5">
        <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          {shellLabel} · 当前项目
        </span>
        {!isScript && (
          <Button type="button" size="sm" variant="secondary" onClick={() => void runInTerminal()}>
            <Play size={12} strokeWidth={1.5} aria-hidden />
            在终端运行
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!output.trim()}
          onClick={sendBackToConversation}
        >
          <Send size={12} strokeWidth={1.5} aria-hidden />
          将结果发回对话
        </Button>
      </div>
    </div>
  );
});
