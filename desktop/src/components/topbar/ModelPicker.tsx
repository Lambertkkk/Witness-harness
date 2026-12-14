import { Check, ChevronDown, GraduationCap, Search, Shield } from "lucide-react";
import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { MODES, PERMISSIONS, PROVIDERS_FRONTEND, REASONING_LEVELS, type ModelOption } from "../../lib/models";
import { mergeProviderModels, useCustomModels } from "../../lib/customModels";
import { OPEN_SETTINGS_EVENT, useConfiguredProviders } from "../../lib/modelConfig";
import { usePluginProviders } from "../../lib/pluginProviders";
import { Segmented } from "../../ui/primitives/Segmented";
import type { SandboxMode } from "../../types/harness";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

/** File sandbox tiers (server confinePath): workspace-confined,
 *  trusted-read (default; skill/plugin dirs readable), off. */
const SANDBOXES: Array<{ id: SandboxMode; label: string; hint: string }> = [
  { id: "workspace", label: "工作区沙箱", hint: "只限工作区" },
  { id: "trusted", label: "信任目录只读", hint: "可读说明书" },
  { id: "off", label: "关闭沙箱", hint: "任意读写" },
];
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

/**
 * Shared model/permission pickers — the topbar group and the welcome
 * composer render the same lists from the same store selection, differing
 * only in trigger chrome (passed via className). The model picker is a
 * searchable popover (22 models across providers do not fit a plain menu);
 * the permission picker stays a small dropdown menu.
 */

export function ModelMenuButton({
  currentId,
  providerId,
  onSelect,
  className,
  align = "start",
  side = "bottom",
  reasoningId,
  onReasoningChange,
}: {
  currentId: string;
  /** Current provider: selection is scoped by provider+model because
   *  the same wire id (e.g. deepseek-flash) exists under several
   *  providers — id-only matching ticked two rows at once. */
  providerId?: string;
  onSelect: (id: string, providerId: string) => void;
  className?: string;
  align?: "start" | "end";
  side?: "top" | "bottom";
  reasoningId?: string;
  onReasoningChange?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
    }
  }, [open]);

  const customs = useCustomModels();
  const configured = useConfiguredProviders();
  const pluginProviders = usePluginProviders();
  const baseProviders = [
    ...PROVIDERS_FRONTEND,
    ...pluginProviders.filter((pp) => !PROVIDERS_FRONTEND.some((fp) => fp.id === pp.id)),
  ];
  const q = query.trim().toLowerCase();
  // Only configured providers' models are offered — nothing selectable
  // before the user has actually set a provider up.
  // A plugin provider backed by a local login file counts as configured:
  // the server resolves its token at prompt time.
  const effectiveConfigured = new Set([
    ...configured,
    ...pluginProviders.filter((p) => p.authAvailable).map((p) => p.id),
  ]);
  const filtered = baseProviders.filter((p) => effectiveConfigured.has(p.id)).map((p) => {
    const models = mergeProviderModels(p, customs);
    return {
      ...p,
      models: models.filter((m) =>
        !q
          ? true
          : `${m.id} ${m.label} ${m.hint} ${p.label}`.toLowerCase().includes(q),
      ),
    };
  }).filter((p) => p.models.length > 0);
  const flat = filtered.flatMap((p) => p.models);
  const allModels = baseProviders.flatMap((p) => mergeProviderModels(p, customs));
  const foundCurrent =
    (providerId
      ? allModels.find((m) => m.id === currentId && m.provider === providerId)
      : undefined) ?? allModels.find((m) => m.id === currentId);
  const currentConfigured = !!foundCurrent && effectiveConfigured.has(foundCurrent.provider);
  const current = currentConfigured ? foundCurrent : undefined;
  let counter = -1;

  const pick = (m: ModelOption) => {
    onSelect(m.id, m.provider);
    setOpen(false);
    toast.success(`模型已切换：${m.label}`, {
      description: "下一轮对话起生效",
    });
  };

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!flat.length) return;
      const next =
        e.key === "ArrowDown"
          ? (index + 1) % flat.length
          : (index - 1 + flat.length) % flat.length;
      setIndex(next);
      requestAnimationFrame(() => {
        listRef.current
          ?.querySelector(`[data-model-idx="${next}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
    } else if (e.key === "Enter") {
      const m = flat[index];
      if (m) {
        e.preventDefault();
        pick(m);
      }
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="选择模型"
          className={cn(
            "flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]",
            className,
          )}
        >
          <span
            title={current?.label}
            className={cn(
              "min-w-0 truncate",
              currentConfigured
                ? "font-medium text-[var(--color-primary)]"
                : "text-[var(--color-muted)]",
            )}
          >
            {current?.label ?? "未配置模型"}
          </span>
          {/* No "default" suffix: it marks the default MODEL and was
              routinely misread as the reasoning strength not applying. */}
          <ChevronDown size={12} className="opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side={side}
        className="flex w-80 flex-col p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          requestAnimationFrame(() => inputRef.current?.focus());
        }}
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-line)] px-3 py-2">
          <Search size={13} className="shrink-0 text-[var(--color-muted)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={onSearchKeyDown}
            placeholder="搜索模型..."
            aria-label="搜索模型"
            className="w-full bg-transparent text-[length:var(--font-size-body)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:outline-none"
          />
        </div>

        <div
          ref={listRef}
          role="listbox"
          aria-label="模型"
          className="overflow-y-auto p-1"
          style={{
            maxHeight: `calc(var(--radix-popover-content-available-height) - ${reasoningId ? "104px" : "44px"})`,
          }}
        >
          {flat.length === 0 ? (
            effectiveConfigured.size === 0 ? (
              <div role="presentation" className="flex flex-col items-center gap-2 px-3 py-4 text-center">
                <span className="text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-muted)]">
                  尚未配置模型服务。在设置里选择服务商、填写 API Key 并应用后，模型会出现在这里。
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT));
                  }}
                  className="rounded-[var(--radius-chip)] border border-[var(--color-line)] px-2.5 py-1 text-[length:var(--font-size-meta)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]"
                >
                  打开设置
                </button>
              </div>
            ) : (
              <div role="presentation" className="px-2 py-3 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
                没有匹配的模型
              </div>
            )
          ) : (
            filtered.map((p) => (
              <div key={p.id}>
                <div role="presentation" className="px-2 py-1 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
                  {p.label}
                </div>
                {p.models.map((m) => {
                  counter++;
                  const i = counter;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="option"
                      aria-selected={i === index}
                      data-model-idx={i}
                      onMouseEnter={() => setIndex(i)}
                      onClick={() => pick(m)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1.5 text-left text-[length:var(--font-size-body)] transition-colors duration-[var(--dur-fast)]",
                        i === index
                          ? "bg-[var(--color-hover)] text-[var(--color-primary)]"
                          : "text-[var(--color-secondary)]",
                      )}
                    >
                      <span className="w-3 shrink-0">
                        {currentId === m.id &&
                          (!providerId || m.provider === providerId) && (
                            <Check size={12} />
                          )}
                      </span>
                      <span className="truncate font-medium">{m.label}</span>
                      <span className="ml-auto shrink-0 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                        {m.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {reasoningId && onReasoningChange ? (
          <div className="shrink-0 border-t border-[var(--color-line)] px-2 py-1.5">
            <div className="mb-1.5 text-[length:var(--font-size-caption)] font-medium text-[var(--color-secondary)]">
              推理强度
            </div>
            <Segmented
              ariaLabel="推理强度"
              size="sm"
              fill
              value={reasoningId}
              onChange={onReasoningChange}
              options={REASONING_LEVELS.map((l) => ({ value: l.id, label: l.label }))}
            />
          </div>
        ) : (
          <div className="shrink-0 border-t border-[var(--color-line)] px-3 py-1.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            选择后对下一轮对话生效
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function ModelPicker({
  currentId,
  providerId,
  onSelect,
  reasoningId,
  onReasoningChange,
}: {
  currentId: string;
  providerId?: string;
  onSelect: (id: string, providerId: string) => void;
  reasoningId?: string;
  onReasoningChange?: (id: string) => void;
}) {
  return (
    <ModelMenuButton
      currentId={currentId}
      providerId={providerId}
      onSelect={onSelect}
      reasoningId={reasoningId}
      onReasoningChange={onReasoningChange}
      className="h-6 rounded-[var(--radius-chip)] px-1.5 text-[var(--color-secondary)] hover:text-[var(--color-primary)]"
    />
  );
}

export function PermissionMenuButton({
  currentId,
  onSelect,
  className,
  withIcon,
  align = "start",
  sandboxId,
  onSandboxSelect,
}: {
  currentId: string;
  onSelect: (id: string) => void;
  className?: string;
  withIcon?: boolean;
  align?: "start" | "end";
  /** File sandbox tier; when provided the menu also lists the tiers. */
  sandboxId?: SandboxMode;
  onSandboxSelect?: (id: SandboxMode) => void;
}) {
  const current = PERMISSIONS.find((m) => m.id === currentId);
  // Full Access means unrestricted: it lifts the default "trusted"
  // tier to "off" automatically (an explicit "workspace" confinement
  // choice is respected), and leaving Full Access restores "trusted"
  // from "off" so the lift never outlives the permission that caused it.
  const selectPermission = (id: string) => {
    onSelect(id);
    if (!onSandboxSelect || !sandboxId) return;
    if (id === "full" && sandboxId === "trusted") {
      onSandboxSelect("off");
      toast.warning("Full Access：沙箱已关闭，可读写任意位置文件（凭据文件仍拦截）");
    } else if (id !== "full" && sandboxId === "off") {
      onSandboxSelect("trusted");
    }
  };
  const selectSandbox = (id: SandboxMode) => {
    onSandboxSelect?.(id);
    if (id === "off") {
      toast.warning("沙箱已关闭：模型可读写任意位置文件（凭据文件仍拦截）");
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="选择权限模式"
          className={cn(
            "flex items-center gap-1.5 whitespace-nowrap text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]",
            className,
          )}
        >
          {withIcon && <Shield size={14} strokeWidth={1.5} className="shrink-0" />}
          <span>{current?.label ?? currentId}</span>
          <ChevronDown size={11} className="opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="min-w-[var(--popover-min)]">
        <DropdownMenuLabel>权限模式</DropdownMenuLabel>
        {PERMISSIONS.map((m) => (
          <DropdownMenuItem key={m.id} onSelect={() => selectPermission(m.id)}>
            <Check
              size={12}
              className={currentId === m.id ? "opacity-100" : "opacity-0"}
            />
            {m.label}
            <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              {m.hint}
            </span>
          </DropdownMenuItem>
        ))}
        {onSandboxSelect && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>文件沙箱</DropdownMenuLabel>
            {SANDBOXES.map((s) => (
              <DropdownMenuItem key={s.id} onSelect={() => selectSandbox(s.id)}>
                <Check
                  size={12}
                  className={sandboxId === s.id ? "opacity-100" : "opacity-0"}
                />
                {s.label}
                <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {s.hint}
                </span>
              </DropdownMenuItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Prompt-mode picker (minimal vs expert). The only difference is the
 * system prompt section the server renders (see EXPERT_SECTION);
 * tools and permissions are unaffected.
 */
export function ModeMenuButton({
  currentId,
  onSelect,
  className,
  withIcon,
  align = "start",
}: {
  currentId: string;
  onSelect: (id: string) => void;
  className?: string;
  withIcon?: boolean;
  align?: "start" | "end";
}) {
  const current = MODES.find((m) => m.id === currentId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="选择提示词模式"
          title="提示词模式"
          className={cn(
            "flex items-center gap-1.5 whitespace-nowrap text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]",
            className,
          )}
        >
          {withIcon && <GraduationCap size={14} strokeWidth={1.5} className="shrink-0" />}
          <span>{current?.label ?? currentId}</span>
          <ChevronDown size={11} className="opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="min-w-[var(--popover-min)]">
        <DropdownMenuLabel>提示词模式</DropdownMenuLabel>
        {MODES.map((m) => (
          <DropdownMenuItem key={m.id} onSelect={() => onSelect(m.id)}>
            <Check
              size={12}
              className={currentId === m.id ? "opacity-100" : "opacity-0"}
            />
            {m.label}
            <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              {m.hint}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PermissionPicker({
  currentId,
  onSelect,
  sandboxId,
  onSandboxSelect,
}: {
  currentId: string;
  onSelect: (id: string) => void;
  sandboxId?: SandboxMode;
  onSandboxSelect?: (id: SandboxMode) => void;
}) {
  return (
    <PermissionMenuButton
      currentId={currentId}
      onSelect={onSelect}
      sandboxId={sandboxId}
      onSandboxSelect={onSandboxSelect}
      className="h-6 rounded-[var(--radius-chip)] px-1.5 text-[var(--color-secondary)] hover:text-[var(--color-primary)]"
    />
  );
}
