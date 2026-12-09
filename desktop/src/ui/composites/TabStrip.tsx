import { cn } from "../../lib/cn";
import { CountChip } from "../primitives/Chip";
import { Text } from "../primitives/Text";

/**
 * L2 TabStrip — tabs whose selected state is a line, never a filled pill.
 *
 * The marker sits on the divider below the strip so it reads as part of the
 * grid rather than as a badge floating in the header. Roving tabindex and
 * arrow-key navigation are built in; every tab strip in the product behaves
 * the same way with the keyboard.
 */

export interface TabItem<T extends string> {
  id: T;
  label: string;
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
}: {
  tabs: Array<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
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
    <div role="tablist" aria-label={ariaLabel} className={cn("flex items-center gap-0.5", className)}>
      {tabs.map((tab, i) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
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
              "relative flex h-7 items-center gap-1 rounded-[var(--radius-chip)] px-2",
              "text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)]",
              "disabled:pointer-events-none disabled:opacity-45",
              selected
                ? "text-[var(--color-primary)]"
                : "text-[var(--color-muted)] hover:text-[var(--color-secondary)]",
            )}
          >
            {tab.label}
            {tab.count !== undefined && tab.count > 0 && (
              <CountChip value={tab.count} tone={selected ? "accent" : "neutral"} />
            )}
            {/* the selected marker is a line, aligned with the head divider */}
            {selected && (
              <span
                aria-hidden
                className="absolute inset-x-1 -bottom-[var(--spacing-2)] h-[var(--indicator)] rounded-full bg-[var(--color-accent)]"
              />
            )}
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
