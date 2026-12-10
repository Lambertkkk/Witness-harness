import { useEffect, useState } from "react";
import { Command, GitBranch, PanelLeftOpen, PanelRight } from "lucide-react";
import { cn } from "../../lib/cn";
import { usePluginProviders } from "../../lib/pluginProviders";
import { IconButton } from "../../ui/primitives/IconButton";
import { useHarness } from "../../state/store";
import { basename, formatTokens } from "../../lib/format";
import { modLabel } from "../../hooks/useKeyboard";
import { ColumnHead } from "../layout/Column";
import { ModelPicker, PermissionPicker } from "./ModelPicker";
import { UsageRing } from "./UsageMeter";

/** 1px × 20px divider between control groups (v3 §3). */
function GroupDivider() {
  return <span className="hidden h-5 w-px shrink-0 bg-[var(--color-line)] sm:block" aria-hidden />;
}

export function TopBar({
  onOpenPalette,
  dockOpen,
  onToggleDock,
}: {
  onOpenPalette: () => void;
  dockOpen?: boolean;
  onToggleDock?: () => void;
}) {
  const { state, dispatch, adapter } = useHarness();
  const pluginPresets = usePluginProviders();

  const [branch, setBranch] = useState<string | null>(null);
  const cwdKey = state.activeId ? (state.sessions[state.activeId]?.cwd ?? "") : "";
  useEffect(() => {
    let alive = true;
    setBranch(null);
    adapter
      .getGitBranch?.()
      .then((b) => {
        if (alive) setBranch(b);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [adapter, cwdKey]);
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const cwd = session?.cwd ?? "";
  const cwdName = cwd ? basename(cwd) : "";
  // One name, once: the session's project label wins; the directory name
  // is only shown (after a separator) when it adds information beyond
  // that label — previously "workspace workspace" duplicated whenever
  // the project was literally its folder name.
  const projectLabel = session?.project?.trim() ? session.project : cwdName || "当前工作区";
  const showCwdName =
    Boolean(cwdName) && cwdName.toLowerCase() !== projectLabel.trim().toLowerCase();
  // On the empty (welcome) state the composer owns model/permission
  // selection; showing a second, disagreeing pair of pickers up here
  // ("未选择" vs the composer's model) is exactly the incoherence to avoid.
  const empty = state.nodes.length === 0;

  return (
    <ColumnHead className="drag gap-2 px-4">
      {/* left group: project · dir · branch */}
      <div className="no-drag flex min-w-0 items-center gap-2">
        {state.sidebarCollapsed && (
          <IconButton
            label="展开侧栏"
            icon={PanelLeftOpen}
            onClick={() => dispatch({ type: "ui/toggle_sidebar" })}
          />
        )}
        <span className="min-w-0 truncate whitespace-nowrap text-[length:var(--font-size-body)] font-semibold leading-none text-[var(--color-primary)]">
          {projectLabel}
        </span>
        {showCwdName && (
          <>
            <span aria-hidden className="hidden shrink-0 text-[var(--color-muted)] xl:block">
              ·
            </span>
            {window.witness?.pickDirectory ? (
              <button
                type="button"
                title={`${cwd}（点击切换工作区）`}
                aria-label="选择工作区目录"
                onClick={async () => {
                  const picked = await window.witness?.pickDirectory?.();
                  if (!picked) return;
                  dispatch({ type: "ui/reset" });
                  adapter.newSession?.(picked);
                }}
                className="hidden min-w-0 truncate whitespace-nowrap text-left font-code text-[length:var(--font-size-meta)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)] xl:block"
              >
                {cwdName}
              </button>
            ) : (
              <span
                className="hidden min-w-0 truncate whitespace-nowrap font-code text-[length:var(--font-size-meta)] text-[var(--color-muted)] xl:block"
                title={cwd}
              >
                {cwdName}
              </span>
            )}
          </>
        )}
        {branch && (
          <span
            className="hidden shrink-0 items-center gap-1 whitespace-nowrap rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1.5 py-0.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)] md:flex"
            title={branch}
          >
            <GitBranch size={12} strokeWidth={1.5} />
            <span className="font-code">{branch}</span>
          </span>
        )}
      </div>

      {!empty && <GroupDivider />}

      {/* middle group: model · permission (conversation only; yields first
          when narrow). Hidden on the empty state — see `empty` above. */}
      {!empty && (
        <div className="no-drag hidden shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[var(--radius-control)] border border-[var(--color-line)] p-0.5 lg:flex">
          <ModelPicker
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
                  baseURL: plugin?.baseURL ?? "",
                });
              }
            }}
          />
          <span className="h-3 w-px bg-[var(--color-line)]" />
          <PermissionPicker
            currentId={state.permissionId}
            onSelect={(id) => dispatch({ type: "ui/set_permission", permissionId: id })}
          />
        </div>
      )}

      {/* Right-cluster controls sit LEFT-aligned right after the
          model group (no ml-auto): they read as one continuous
          control row starting at the workspace title. */}
      <div className="no-drag flex shrink-0 items-center gap-2 whitespace-nowrap">
        {!empty && <GroupDivider />}

        {(session?.tokensIn ?? 0) + (session?.tokensOut ?? 0) > 0 && (
          <>
            <UsageRing tokensIn={session?.tokensIn ?? 0} tokensOut={session?.tokensOut ?? 0} />
            <span
              className="shrink-0 tabular-nums text-[length:var(--font-size-caption)] text-[var(--color-muted)]"
              title="本会话累计 tokens（最新上下文 + 累计输出）"
            >
              {formatTokens((session?.tokensIn ?? 0) + (session?.tokensOut ?? 0))} tok
            </span>
          </>
        )}

        {onToggleDock && !empty && (
          <IconButton
            label={dockOpen ? "关闭工作面板" : "打开工作面板"}
            icon={PanelRight}
            iconSize="sm"
            active={dockOpen}
            pressed={dockOpen}
            onClick={onToggleDock}
          />
        )}

        <button
          type="button"
          onClick={onOpenPalette}
          aria-label="打开命令面板"
          className="flex h-6 items-center gap-1.5 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:border-[var(--color-line-strong)] hover:text-[var(--color-secondary)]"
        >
          <Command size={12} strokeWidth={1.5} />
          <span>{modLabel}K</span>
        </button>
      </div>
    </ColumnHead>
  );
}
