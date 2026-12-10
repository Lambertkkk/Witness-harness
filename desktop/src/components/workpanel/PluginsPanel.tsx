import { Puzzle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useHarness } from "../../state/store";
import { cn } from "../../lib/cn";
import { IconButton } from "../../ui/primitives/IconButton";
import { EmptyState } from "../../ui/composites/EmptyState";
import { readDisabledPluginNames, writeDisabledPluginNames } from "../../lib/pluginProviders";
import { DockHead } from "./DockHead";
import type { PluginSummary } from "../../types/harness";

/**
 * Plugins panel: manifests discovered by the server
 * (`witness/plugins/list` scans bundled, .harness/plugins/ and
 * ~/.witness/plugins/). Each plugin can be enabled/disabled here;
 * disabling hides its provider models from the picker/settings
 * (persisted server-side in ~/.witness/plugins-state.json, mirrored
 * locally) and hides its bundled MCP entry; the row stays listed so
 * it can be turned back on.
 */
export function PluginsPanel() {
  const { adapter } = useHarness();
  const [plugins, setPlugins] = useState<PluginSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const load = useCallback(async () => {
    try {
      setPlugins((await adapter.listPlugins?.()) ?? []);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [adapter]);

  useEffect(() => {
    void load();
  }, [load, nonce]);

  const toggle = async (p: PluginSummary) => {
    const next = p.enabled === false;
    setPlugins((prev) =>
      prev?.map((x) =>
        x.name === p.name && x.source === p.source ? { ...x, enabled: next } : x,
      ) ?? prev,
    );
    const mirror = readDisabledPluginNames();
    if (next) mirror.delete(p.name.toLowerCase());
    else mirror.add(p.name.toLowerCase());
    writeDisabledPluginNames(mirror);
    const ok =
      (await adapter.setPluginEnabled?.(p.name, next).catch(() => false)) ?? false;
    if (!ok) {
      toast.error("状态保存失败，已回滚");
      void load();
      return;
    }
    toast.success(next ? `已启用 ${p.name}` : `已停用 ${p.name}`);
  };

  const enabledCount = plugins?.filter((p) => p.enabled !== false).length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DockHead
        meta={
          plugins ? (
            <span className="text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              {enabledCount}/{plugins.length} 已启用
            </span>
          ) : undefined
        }
        actions={
          <IconButton
            label="重新扫描插件"
            icon={RefreshCw}
            iconSize="sm"
            onClick={() => setNonce((n) => n + 1)}
          />
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <EmptyState
            icon={Puzzle}
            text={`扫描失败：${error}`}
            action="重试"
            onAction={() => setNonce((n) => n + 1)}
          />
        ) : plugins === null ? (
          <PlainNote text="正在扫描插件…" />
        ) : plugins.length === 0 ? (
          <EmptyState
            icon={Puzzle}
            text="未发现插件。将插件目录放入 .harness/plugins/<名称>/，内含 plugin.json（name / version / description），刷新即可在此看到。"
          />
        ) : (
          <>
            {plugins.map((p) => {
              const enabled = p.enabled !== false;
              return (
                <div
                  key={`${p.source}:${p.path}`}
                  className="border-b border-[var(--color-line)] px-2.5 py-2.5 transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        "min-w-0 truncate text-[length:var(--font-size-body)] font-medium",
                        enabled
                          ? "text-[var(--color-primary)]"
                          : "text-[var(--color-muted)]",
                      )}
                    >
                      {p.name}
                    </span>
                    {p.version && (
                      <span className="shrink-0 font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                        v{p.version}
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                      {p.source === "workspace" ? "工作区" : p.source === "bundled" ? "内置" : "用户"}
                    </span>
                    <PluginSwitch
                      name={p.name}
                      enabled={enabled}
                      onToggle={() => void toggle(p)}
                    />
                  </div>
                  {p.description && (
                    <p
                      className={cn(
                        "m-0 mt-1 text-[length:var(--font-size-meta)] leading-relaxed",
                        enabled
                          ? "text-[var(--color-secondary)]"
                          : "text-[var(--color-muted)]",
                      )}
                    >
                      {p.description}
                    </p>
                  )}
                  {p.provider && (
                    <p className="m-0 mt-1 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
                      {enabled ? (
                        <>
                          模型服务商「{p.provider.label}」· {p.provider.models.length} 个模型
                          <span className="text-[var(--color-muted)]">
                            {" "}
                            · 在设置里配置 Key 后可用
                          </span>
                        </>
                      ) : (
                        <span className="text-[var(--color-muted)]">
                          已停用 — 模型不在选择器中显示
                        </span>
                      )}
                    </p>
                  )}
                  <p
                    className="m-0 mt-1 truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]"
                    title={p.path}
                  >
                    {p.path}
                  </p>
                </div>
              );
            })}
            <p className="m-0 px-2.5 py-2 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
              开关随时生效：停用后其模型不再进入选择器（已打开的会话下一轮起同样有效），
              重新启用即恢复；状态保存在 ~/.witness/plugins-state.json。
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/** Silver switch (on = accent track with dark thumb), matching the
 *  monochrome accent used across the shell. */
function PluginSwitch({
  name,
  enabled,
  onToggle,
}: {
  name: string;
  enabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={enabled ? `停用插件 ${name}` : `启用插件 ${name}`}
      title={enabled ? `停用 ${name}` : `启用 ${name}`}
      onClick={onToggle}
      className={cn(
        "relative h-5 w-9 shrink-0 rounded-full transition-colors duration-[var(--dur-fast)]",
        enabled ? "bg-[var(--color-accent)]" : "bg-[var(--color-active)]",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-[var(--color-base)] transition-transform duration-[var(--dur-fast)]",
          enabled ? "translate-x-4" : "translate-x-0",
        )}
      />
    </button>
  );
}

function PlainNote({ text }: { text: string }) {
  return (
    <p className="m-0 px-2.5 py-6 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
      {text}
    </p>
  );
}
