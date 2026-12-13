import {
  Bot,
  Cloud,
  Copy,
  Presentation,
  Puzzle,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useHarnessActions } from "../../state/store";
import { copyText } from "../../lib/clipboard";
import { cn } from "../../lib/cn";
import { IconButton } from "../../ui/primitives/IconButton";
import { EmptyState } from "../../ui/composites/EmptyState";
import {
  notifyPluginsChanged,
  readDisabledPluginNames,
  writeDisabledPluginNames,
} from "../../lib/pluginProviders";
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
/** Semantic per-plugin glyphs (name first, then kind fallback) —
 *  generic puzzle/sparkle tiles read as noise at dock size. */
function pluginIcon(p: PluginSummary): LucideIcon {
  const n = p.name.toLowerCase();
  if (n.includes("trae")) return Cloud;
  if (n.includes("workbuddy") || n.includes("codebuddy")) return Bot;
  if (n.includes("opencode")) return Terminal;
  if (n.includes("ppt")) return Presentation;
  if (p.provider) return Cloud;
  if (p.skill) return Sparkles;
  return Puzzle;
}

export function PluginsPanel() {
  const { adapter } = useHarnessActions();
  const [plugins, setPlugins] = useState<PluginSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [query, setQuery] = useState("");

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
      // Roll the localStorage mirror back too — load() only fixes the
      // rendered rows; the model picker reads the mirror, so a stale
      // mirror would keep the wrong state after restart.
      const rollback = readDisabledPluginNames();
      if (next) rollback.add(p.name.toLowerCase());
      else rollback.delete(p.name.toLowerCase());
      writeDisabledPluginNames(rollback);
      notifyPluginsChanged();
      toast.error("状态保存失败，已回滚");
      void load();
      return;
    }
    notifyPluginsChanged();
    toast.success(next ? `已启用 ${p.name}` : `已停用 ${p.name}`);
  };

  const enabledCount = plugins?.filter((p) => p.enabled !== false).length;
  const q = query.trim().toLowerCase();
  const filtered = q
    ? (plugins ?? []).filter((p) =>
        [p.name, p.description, p.path, p.provider?.label ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(q),
      )
    : (plugins ?? []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DockHead
        meta={
          plugins ? (
            <span className="shrink-0 rounded-full border border-[var(--color-line)] px-2 py-0.5 text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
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

      <div className="px-3 pb-1 pt-2.5">
        <div className="relative">
          <Search
            size={13}
            strokeWidth={1.5}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索插件…"
            aria-label="搜索插件"
            spellCheck={false}
            className="h-8 w-full rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] pl-8 pr-7 text-[length:var(--font-size-body)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setQuery("")}
              className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
            >
              <X size={12} strokeWidth={1.5} />
            </button>
          )}
        </div>
      </div>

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
          <div className="flex flex-col gap-2.5 p-3">
            {filtered.length === 0 && (
              <PlainNote text={`没有匹配「${query.trim()}」的插件`} />
            )}
            {filtered.map((p) => {
              const enabled = p.enabled !== false;
              const KindIcon = pluginIcon(p);
              const kindLabel = p.provider ? "模型服务商" : p.skill ? "技能" : "工具插件";
              const metaLine = p.provider
                ? enabled
                  ? `${kindLabel} · ${p.provider.models.length} 个模型${
                      p.provider.authAvailable ? " · 本地登录态可用" : " · 需在设置里配置"
                    }`
                  : "已停用 — 模型不在选择器中显示"
                : p.skill
                  ? enabled
                    ? "技能包 · 模型按需自动执行其工作流"
                    : "已停用 — 技能目录不再注入会话"
                  : enabled
                    ? "工具插件 · 在 MCP 面板安装到工作区"
                    : "已停用";
              return (
                <div
                  key={`${p.source}:${p.path}`}
                  className={cn(
                    "rounded-[var(--radius-block)] border border-[var(--color-line)] px-3 py-2.5 transition-colors duration-[var(--dur-fast)] hover:border-[var(--color-line-strong)] hover:bg-[var(--color-hover)]",
                    !enabled && "opacity-70",
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      aria-hidden
                      className={cn(
                        "grid h-9 w-9 shrink-0 place-items-center rounded-[var(--radius-control)] border",
                        enabled
                          ? "border-[var(--color-line-strong)] bg-[var(--color-elevated)] text-[var(--color-primary)]"
                          : "border-[var(--color-line)] bg-transparent text-[var(--color-muted)]",
                      )}
                    >
                      <KindIcon size={18} strokeWidth={1.5} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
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
                          <span className="shrink-0 rounded-[var(--radius-tiny)] border border-[var(--color-line)] px-1 font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                            v{p.version}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                        {metaLine}
                      </span>
                    </span>
                    <span className="shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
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
                      title={p.description}
                      className={cn(
                        "m-0 mt-1.5 line-clamp-2 text-[length:var(--font-size-meta)] leading-relaxed",
                        enabled
                          ? "text-[var(--color-secondary)]"
                          : "text-[var(--color-muted)]",
                      )}
                    >
                      {p.description}
                    </p>
                  )}
                  <div className="mt-2 flex items-center gap-1 border-t border-[var(--color-line)] pt-1.5">
                    <span
                      className="min-w-0 flex-1 truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]"
                      title={p.path}
                    >
                      {p.path}
                    </span>
                    <IconButton
                      label="复制插件路径"
                      icon={Copy}
                      iconSize="sm"
                      onClick={() => {
                        void copyText(p.path).then((ok) =>
                          ok ? toast.success("路径已复制") : toast.error("复制失败"),
                        );
                      }}
                    />
                  </div>
                </div>
              );
            })}
            <p className="m-0 px-1 pt-1 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
              开关随时生效：停用后其模型不再进入选择器（已打开的会话下一轮起同样有效），
              重新启用即恢复；状态保存在 ~/.witness/plugins-state.json。
            </p>
          </div>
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
