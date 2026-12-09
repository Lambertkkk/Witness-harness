import { Check, ChevronDown } from "lucide-react";
import * as React from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

/** The one model list for the whole shell (topbar picker + welcome composer). */
export const MODELS = [
  { id: "deepseek-flash", label: "deepseek-flash", hint: "快速" },
  { id: "deepseek-reasoner", label: "deepseek-reasoner", hint: "推理" },
  { id: "longcat", label: "LongCat-2.5", hint: "长上下文" },
];

export function ModelPicker({ current }: { current?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex h-6 items-center gap-1 rounded-[var(--radius-chip)] px-1.5 text-[length:var(--font-size-meta)] text-[var(--color-secondary)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
        >
          <span className="font-medium text-[var(--color-primary)]">{current ?? "未选择"}</span>
          <ChevronDown size={11} className="opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[var(--popover-min)]">
        <DropdownMenuLabel>模型</DropdownMenuLabel>
        {MODELS.map((m) => (
          <DropdownMenuItem
            key={m.id}
            // Selection is cosmetic until the adapter protocol carries a
            // model parameter; it must not mutate connection state.
            onSelect={() => {}}
          >
            <Check
              size={12}
              className={current === m.id ? "opacity-100" : "opacity-0"}
            />
            <span className="font-code">{m.label}</span>
            <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              {m.hint}
            </span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <div className="px-2 py-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
          模型切换在真实模式生效
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const MODES = [
  { id: "chat", label: "Chat", hint: "只读" },
  { id: "agent", label: "Agent", hint: "可写工作区" },
  { id: "full", label: "Full Access", hint: "无限制" },
];

export function PermissionPicker() {
  const [mode, setMode] = React.useState("agent");
  const current = MODES.find((m) => m.id === mode);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex h-6 items-center gap-1 rounded-[var(--radius-chip)] px-1.5 text-[length:var(--font-size-meta)] text-[var(--color-secondary)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
        >
          <span>{current?.label}</span>
          <ChevronDown size={11} className="opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[var(--popover-min)]">
        <DropdownMenuLabel>权限模式</DropdownMenuLabel>
        {MODES.map((m) => (
          <DropdownMenuItem key={m.id} onSelect={() => setMode(m.id)}>
            <Check size={12} className={mode === m.id ? "opacity-100" : "opacity-0"} />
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

