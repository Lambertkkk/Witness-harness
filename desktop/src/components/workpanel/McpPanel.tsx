import { ChevronRight, Network, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "../../lib/cn";
import { useHarness } from "../../state/store";
import { IconButton } from "../../ui/primitives/IconButton";
import { Button } from "../../ui/primitives/Button";
import { EmptyState } from "../../ui/composites/EmptyState";
import { DockHead } from "./DockHead";
import type { McpListResult, McpServerSummary } from "../../types/harness";

const SOURCE_LABEL: Record<McpServerSummary["source"], string> = {
  workspace: "工作区",
  user: "用户级",
  workbuddy: "WorkBuddy",
  codebuddy: "CodeBuddy",
  bundled: "内置插件",
};

const INPUT_CLASS =
  "h-7 w-full rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-2 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none";

/**
 * MCP panel: every installed server across config sources (workspace
 * `.harness/mcp.json`, user-level, WorkBuddy/CodeBuddy local configs).
 * Rows expand to full command/env details; probe spawns workspace servers
 * to test them; the add form writes back to the workspace config only.
 */
export function McpPanel() {
  const { adapter, state } = useHarness();
  const [result, setResult] = useState<McpListResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probingName, setProbingName] = useState<string | "all" | null>(null);
  const [nonce, setNonce] = useState(0);
  const [showAdd, setShowAdd] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftCommand, setDraftCommand] = useState("");
  const [draftArgs, setDraftArgs] = useState("");
  const [draftEnv, setDraftEnv] = useState("");
  const [saving, setSaving] = useState(false);

  const loadSeqRef = useRef(0);
  // Separate sequence for probe: sharing load's counter meant a
  // load during probing (or vice versa) silently discarded the
  // other operation's result.
  const probeSeqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const r = (await adapter.listMcpServers?.(false)) ?? { servers: [] };
      if (loadSeqRef.current !== seq) return;
      setResult(r);
      setError(null);
    } catch (e) {
      if (loadSeqRef.current === seq)
        setError(e instanceof Error ? e.message : String(e));
    }
  }, [adapter]);

  useEffect(() => {
    void load();
  }, [load, nonce]);

  const probe = async (onlyName?: string) => {
    const seq = ++probeSeqRef.current;
    setProbingName(onlyName ?? "all");
    try {
      const probed = (await adapter.listMcpServers?.(true, onlyName)) ?? { servers: [] };
      if (probeSeqRef.current !== seq) return;
      setResult((prev) => {
        if (!prev) return probed;
        const byName = new Map(probed.servers.map((s) => [s.name, s]));
        return {
          ...prev,
          servers: prev.servers.map((s) => byName.get(s.name) ?? s),
        };
      });
    } catch (e) {
      toast.error(`检测失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setProbingName(null);
    }
  };

  const install = async (s: McpServerSummary) => {
    const ok =
      (await adapter
        .addMcpServer?.({ name: s.name, command: s.command, args: s.args })
        .catch(() => false)) ?? false;
    if (ok) {
      toast.success(`已安装 ${s.name} 到当前工作区，下一轮对话可调用其工具`);
      void load();
    } else {
      toast.error("安装失败");
    }
  };

  const trustWorkspace = async () => {
    const cwd = state.activeId ? state.sessions[state.activeId]?.cwd : undefined;
    const ok =
      (await adapter.trustMcpWorkspace?.(cwd).catch(() => false)) ?? false;
    if (ok) {
      toast.success("已信任此工作区，重新检测即可连接其 MCP 服务器");
      void load();
      void probe();
    } else {
      toast.error("信任保存失败");
    }
  };

  const remove = async (name: string) => {
    const ok = (await adapter.removeMcpServer?.(name).catch(() => false)) ?? false;
    if (ok) {
      toast.success(`已移除 ${name}`);
      void load();
    } else {
      toast.error("移除失败");
    }
  };

  const saveNew = async () => {
    const name = draftName.trim();
    const command = draftCommand.trim();
    if (!name || !command) {
      toast.error("名称和命令必填");
      return;
    }
    const env: Record<string, string> = {};
    for (const line of draftEnv.split(/\r?\n/)) {
      const eq = line.indexOf("=");
      if (eq > 0) env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    setSaving(true);
    const ok =
      (await adapter
        .addMcpServer?.({
          name,
          command,
          args: draftArgs.trim() ? draftArgs.trim().split(/\s+/) : undefined,
          env: Object.keys(env).length ? env : undefined,
        })
        .catch(() => false)) ?? false;
    setSaving(false);
    if (ok) {
      toast.success(`已添加 MCP：${name}`);
      setDraftName("");
      setDraftCommand("");
      setDraftArgs("");
      setDraftEnv("");
      setShowAdd(false);
      void load();
    } else {
      toast.error("添加失败");
    }
  };

  const servers = result?.servers ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DockHead
        meta={
          servers ? (
            <span className="text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              {servers.length} 个已安装
            </span>
          ) : undefined
        }
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={probingName !== null}
              onClick={() => {
                if (!servers?.some((s) => s.source === "workspace")) {
                  toast.info("没有工作区 MCP 配置可探测（其他来源仅展示）");
                  return;
                }
                void probe();
              }}
            >
              {probingName === "all" ? "检测中…" : "检测连接"}
            </Button>
            <IconButton
              label="添加 MCP 服务器"
              icon={Plus}
              iconSize="sm"
              onClick={() => setShowAdd((v) => !v)}
            />
            <IconButton
              label="重新读取配置"
              icon={RefreshCw}
              iconSize="sm"
              disabled={probingName !== null}
              onClick={() => setNonce((n) => n + 1)}
            />
          </>
        }
      />

      {showAdd && (
        <form
          className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--color-line)] px-2.5 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            void saveNew();
          }}
        >
          <div className="grid grid-cols-2 gap-1.5">
            <input
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder="名称（如 filesystem）"
              aria-label="MCP 名称"
              className={INPUT_CLASS}
            />
            <input
              value={draftCommand}
              onChange={(e) => setDraftCommand(e.target.value)}
              placeholder="命令（如 npx）"
              aria-label="MCP 命令"
              spellCheck={false}
              className={INPUT_CLASS}
            />
          </div>
          <input
            value={draftArgs}
            onChange={(e) => setDraftArgs(e.target.value)}
            placeholder="参数（空格分隔，如 -y @scope/server /path）"
            aria-label="MCP 参数"
            spellCheck={false}
            className={INPUT_CLASS}
          />
          <textarea
            value={draftEnv}
            onChange={(e) => setDraftEnv(e.target.value)}
            placeholder={"环境变量（每行 KEY=VALUE，可留空）"}
            aria-label="MCP 环境变量"
            rows={2}
            spellCheck={false}
            className="w-full resize-none rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-2 py-1.5 font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
          />
          <div className="flex items-center gap-1.5">
            <Button type="submit" size="sm" variant="primary" disabled={saving}>
              {saving ? "保存中…" : "添加到工作区配置"}
            </Button>
            <span className="text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              写入 .harness/mcp.json
            </span>
          </div>
        </form>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <EmptyState
            icon={Network}
            text={`读取失败：${error}`}
            action="重试"
            onAction={() => setNonce((n) => n + 1)}
          />
        ) : servers === null ? (
          <p className="m-0 px-2.5 py-6 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            正在读取 MCP 配置…
          </p>
        ) : servers.length === 0 ? (
          <EmptyState
            icon={Network}
            text={
              result?.configError ??
              "没有已安装的 MCP 服务器。用上方 + 添加到工作区配置，或在 .harness/mcp.json、~/.witness/mcp.json、WorkBuddy/CodeBuddy 本地配置中声明。"
            }
          />
        ) : (
          <>
            {result?.configError && (
              <p className="m-0 border-b border-[var(--color-line)] px-2.5 py-2 text-[length:var(--font-size-meta)] text-[var(--color-warning)]">
                {result.configError}
              </p>
            )}
            {servers.map((s) => (
              <ServerRow
                key={`${s.source}:${s.name}`}
                server={s}
                probing={probingName === s.name}
                onProbe={() => void probe(s.name)}
                onRemove={() => void remove(s.name)}
                onInstall={() => void install(s)}
                onTrust={() => void trustWorkspace()}
              />
            ))}
            <p className="m-0 px-2.5 py-2 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
              连接状态只在点探测时实测（仅工作区配置可探测）；内置插件需点「安装到工作区」后其工具才会在会话中可用。
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function ServerRow({
  server,
  probing,
  onProbe,
  onRemove,
  onInstall,
  onTrust,
}: {
  server: McpServerSummary;
  probing: boolean;
  onProbe: () => void;
  onRemove: () => void;
  onInstall: () => void;
  onTrust: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Two-step remove: first click arms (“再次点击确认移除”), second
  // executes. A single misclick used to delete the workspace config.
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  useEffect(() => {
    if (!confirmingRemove) return;
    const t = setTimeout(() => setConfirmingRemove(false), 3000);
    return () => clearTimeout(t);
  }, [confirmingRemove]);
  const statusText =
    server.connected === null
      ? "未检测"
      : server.connected
        ? `已连接 · ${server.toolCount} 个工具`
        : (server.error ?? "未连接");
  const commandLine = server.url ?? [server.command, ...server.args].filter(Boolean).join(" ");
  const isWorkspace = server.source === "workspace";

  return (
    <div className="border-b border-[var(--color-line)]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        style={{ minHeight: "var(--sidebar-item-height)" }}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
      >
        <ChevronRight
          size={12}
          strokeWidth={1.5}
          className={cn(
            "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
            open && "rotate-90",
          )}
        />
        <span
          aria-hidden
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            server.connected === null && "bg-[var(--color-secondary)]",
            server.connected === true && "bg-[var(--color-success)]",
            server.connected === false && "bg-[var(--color-danger)]",
          )}
        />
        <span className="min-w-0 truncate text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
          {server.name}
        </span>
        <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          {SOURCE_LABEL[server.source]}
        </span>
        <span
          className={cn(
            "ml-auto min-w-0 shrink truncate text-[length:var(--font-size-meta)]",
            server.connected === false
              ? "text-[var(--color-danger)]"
              : "text-[var(--color-muted)]",
          )}
          title={statusText}
        >
          {statusText}
        </span>
      </button>

      {open && (
        <div className="px-2.5 pb-2.5 pl-7">
          {commandLine && (
            <p
              className="m-0 truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]"
              title={commandLine}
            >
              {commandLine}
            </p>
          )}
          {server.envKeys.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {server.envKeys.map((key) => (
                <span
                  key={key}
                  className="rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1 py-px font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]"
                >
                  {key}
                </span>
              ))}
            </div>
          )}
          <div className="mt-2 flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={!isWorkspace || probing}
              title={isWorkspace ? "启动该服务器检测连接" : "仅工作区配置可探测"}
              onClick={onProbe}
            >
              {probing ? "检测中…" : "检测连接"}
            </Button>
            {isWorkspace && server.error?.includes("未信任") && (
              <Button
                size="sm"
                variant="primary"
                title="允许此工作区 .harness/mcp.json 中声明的命令在本机启动"
                onClick={onTrust}
              >
                信任此工作区
              </Button>
            )}
            {server.source === "bundled" && (
              <Button size="sm" variant="primary" onClick={onInstall}>
                安装到工作区
              </Button>
            )}
            {isWorkspace ? (
              <button
                type="button"
                onClick={() => {
                  if (confirmingRemove) onRemove();
                  else setConfirmingRemove(true);
                }}
                className="flex items-center gap-1 rounded-[var(--radius-chip)] px-2 py-1 text-[length:var(--font-size-meta)] text-[var(--color-danger)] transition-colors hover:bg-[var(--color-hover)]"
              >
                <Trash2 size={13} strokeWidth={1.5} />
                {confirmingRemove ? "再次点击确认移除" : "移除"}
              </button>
            ) : (
              <span className="text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                来自本机其他客户端配置，仅展示
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
