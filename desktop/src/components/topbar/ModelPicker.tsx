import { Check, ChevronDown, Shield } from "lucide-react";
import { cn } from "../../lib/cn";
import { MODELS, PERMISSIONS, PROVIDERS_FRONTEND, REASONING_LEVELS } from "../../lib/models";
import { Segmented } from "../../ui/primitives/Segmented";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

/**
 * Shared model/permission menu buttons — the topbar group and the welcome
 * composer render the same lists from the same store selection, differing
 * only in trigger chrome (passed via className).
 */

export function ModelMenuButton({
  currentId,
  onSelect,
  className,
  showDefault,
  align = "start",
  side = "bottom",
  reasoningId,
  onReasoningChange,
}: {
  currentId: string;
  onSelect: (id: string) => void;
  className?: string;
  /** Show the muted "default" suffix for the default model (composer style). */
  showDefault?: boolean;
  align?: "start" | "end";
  side?: "top" | "bottom";
  reasoningId?: string;
  onReasoningChange?: (id: string) => void;
}) {
  const current = MODELS.find((m) => m.id === currentId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="选择模型"
          className={cn(
            "flex items-center gap-1.5 whitespace-nowrap text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]",
            className,
          )}
        >
          <span className="font-medium text-[var(--color-primary)]">
            {current?.label ?? currentId ?? "未选择"}
          </span>
          {showDefault && currentId === MODELS[0].id && (
            <span className="text-[var(--color-muted)]">default</span>
          )}
          <ChevronDown size={12} className="opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} side={side} className="w-64 min-w-[var(--popover-min)]">
        <div
          className="overflow-y-auto"
          style={{ maxHeight: "var(--radix-dropdown-menu-content-available-height)" }}
        >
        {PROVIDERS_FRONTEND.filter((p) => p.models.length > 0).map((p) => (
          <div key={p.id}>
            <DropdownMenuLabel>{p.label}</DropdownMenuLabel>
            {p.models.map((m) => (
              <DropdownMenuItem key={m.id} onSelect={() => onSelect(m.id)}>
                <Check
                  size={12}
                  className={currentId === m.id ? "opacity-100" : "opacity-0"}
                />
                <span className="font-code">{m.label}</span>
                <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {m.hint}
                </span>
              </DropdownMenuItem>
            ))}
          </div>
        ))}
        {reasoningId && onReasoningChange ? (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 py-1.5">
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
          </>
        ) : (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 py-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              选择后对下一轮对话生效
            </div>
          </>
        )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ModelPicker({
  currentId,
  onSelect,
  reasoningId,
  onReasoningChange,
}: {
  currentId: string;
  onSelect: (id: string) => void;
  reasoningId?: string;
  onReasoningChange?: (id: string) => void;
}) {
  return (
    <ModelMenuButton
      currentId={currentId}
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
}: {
  currentId: string;
  onSelect: (id: string) => void;
  className?: string;
  withIcon?: boolean;
  align?: "start" | "end";
}) {
  const current = PERMISSIONS.find((m) => m.id === currentId);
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
}: {
  currentId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <PermissionMenuButton
      currentId={currentId}
      onSelect={onSelect}
      className="h-6 rounded-[var(--radius-chip)] px-1.5 text-[var(--color-secondary)] hover:text-[var(--color-primary)]"
    />
  );
}
