import { Puzzle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useHarness } from "../../state/store";
import { IconButton } from "../../ui/primitives/IconButton";
import { EmptyState } from "../../ui/composites/EmptyState";
import { DockHead } from "./DockHead";
import type { PluginSummary } from "../../types/harness";

/**
 * Plugins panel: manifests discovered by the server
 * (`witness/plugins/list` scans .harness/plugins/ and ~/.witness/plugins/).
 * Discovery only for now — no enable/disable pretending: the runtime
 * loader does not execute plugin entries yet, so this panel shows what
 * is installed and where, nothing more.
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

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DockHead
        meta={
          plugins ? (
            <span className="text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
              {plugins.length} 个已发现 · .harness/plugins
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
            {plugins.map((p) => (
              <div
                key={`${p.source}:${p.path}`}
                className="border-b border-[var(--color-line)] px-2.5 py-2 transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
              >
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 truncate text-[length:var(--font-size-section)] font-medium text-[var(--color-primary)]">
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
                </div>
                {p.description && (
                  <p className="m-0 mt-0.5 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
                    {p.description}
                  </p>
                )}
                {p.provider && (
                  <p className="m-0 mt-0.5 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
                    模型服务商「{p.provider.label}」· {p.provider.models.length} 个模型
                    <span className="text-[var(--color-muted)]">
                      {" "}
                      · 在设置里配置 Key 后可用
                    </span>
                  </p>
                )}
                <p
                  className="m-0 mt-0.5 truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]"
                  title={p.path}
                >
                  {p.path}
                </p>
              </div>
            ))}
            <p className="m-0 px-2.5 py-2 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
              在 plugin.json 中声明 provider（端点/模型/Key 环境变量）即可把模型接入选择器；
              没有 provider 声明的插件仅作清单展示。
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function PlainNote({ text }: { text: string }) {
  return (
    <p className="m-0 px-2.5 py-6 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
      {text}
    </p>
  );
}
