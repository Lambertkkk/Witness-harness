import type { LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import { CountChip } from "../primitives/Chip";
import { Text } from "../primitives/Text";

/**
 * L2 TabStrip — tabs whose selected state is a soft wash (never a saturated
 * fill) plus primary text. The wash stays inside the button bounds, so the
 * strip can scroll horizontally at narrow widths without clipping state.
 * Roving tabindex and arrow-key navigation are built in; every tab strip
 * in the product behaves the same way with the keyboard.
 */

export interface TabItem<T extends string> {
  id: T;
  label: string;
  /** Optional leading icon (dock tabs are icon-led so narrow rails fit). */
  icon?: LucideIcon;
  /** A count badge shown after the label (changes, files, errors…). */
  count?: number;
  disabled?: boolean;
}

export function TabStrip<T extends string>({
  tabs,
  value,
  onChange,
  ariaLabel,
  className,
  iconOnly = false,
}: {
  tabs: Array<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
  /** Icon-led compact mode for narrow rails: labels move to tooltips,
      counts collapse to a corner dot so every tab stays visible. */
  iconOnly?: boolean;
}) {
  const move = (from: number, delta: number) => {
    const enabled = tabs.map((t, i) => ({ t, i })).filter(({ t }) => !t.disabled);
    if (!enabled.length) return;
    const pos = enabled.findIndex(({ i }) => i === from);
    const next = enabled[(pos + delta + enabled.length) % enabled.length];
    onChange(next.t.id);
    requestAnimationFrame(() => {
      document.getElementById(`tab-${next.t.id}`)?.focus();
    });
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "flex max-w-full items-center gap-0.5 overflow-x-auto",
        iconOnly &&
          "rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] p-0.5",
        className,
      )}
    >
      {tabs.map((tab, i) => {
        const selected = tab.id === value;
        const TabIcon = tab.icon;
        const count = tab.count !== undefined && tab.count > 0 ? tab.count : undefined;
        const tip = count !== undefined ? `${tab.label}（${count}）` : tab.label;
        return (
          <button
            key={tab.id}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-label={iconOnly ? tip : undefined}
            title={iconOnly ? tip : undefined}
            aria-controls={`tabpanel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                move(i, 1);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                move(i, -1);
              } else if (e.key === "Home") {
                e.preventDefault();
                move(-1, 1);
              } else if (e.key === "End") {
                e.preventDefault();
                move(0, tabs.length - 1);
              }
            }}
            className={cn(
              "relative flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[var(--radius-chip)] px-1.5",
              "text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)]",
              iconOnly && "h-7 w-8 justify-center px-0",
              "disabled:pointer-events-none disabled:opacity-45",
              selected
                ? "bg-[var(--color-hover)] font-medium text-[var(--color-primary)]"
                : "text-[var(--color-muted)] hover:bg-[var(--color-hover)] hover:text-[var(--color-secondary)]",
            )}
          >
            {TabIcon && (
              <TabIcon
                size={15}
                strokeWidth={1.5}
                aria-hidden
                className={cn("shrink-0", selected ? "text-[var(--color-primary)]" : "text-[var(--color-muted)]")}
              />
            )}
            {!iconOnly && tab.label}
            {count !== undefined && !iconOnly && (
              <CountChip value={count} tone={selected ? "accent" : "neutral"} />
            )}
            {count !== undefined && iconOnly && (
              <span
                aria-hidden
                className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--color-accent)]"
              />
            )}
{/* selected state is the wash on the button itself (see className above) */}
          </button>
        );
      })}
    </div>
  );
}

/** The panel a tab controls. Kept here so the id contract stays in one file. */
export function TabPanel({
  id,
  active,
  children,
}: {
  id: string;
  active: boolean;
  children: React.ReactNode;
}) {
  if (!active) return null;
  return (
    <div role="tabpanel" id={`tabpanel-${id}`} aria-labelledby={`tab-${id}`} tabIndex={0}>
      {children}
    </div>
  );
}

/** Small helper for the label + value lines that appear under a tab. */
export function TabMeta({ children }: { children: React.ReactNode }) {
  return (
    <Text size="caption" tone="muted">
      {children}
    </Text>
  );
}
