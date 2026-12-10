import { File, FolderClosed, Image as ImageIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import { Tip } from "../ui/tooltip";

/**
 * A file reference chip. Shows the basename as the label and the full path in
 * a tooltip — the layout carries "where", the text carries only "what".
 */
export function FileRefChip({
  path,
  kind = "file",
  onOpen,
  className,
}: {
  path: string;
  kind?: "file" | "folder" | "image";
  onOpen?: (path: string) => void;
  className?: string;
}) {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const Icon = kind === "folder" ? FolderClosed : kind === "image" ? ImageIcon : File;

  return (
    <Tip label={<span className="font-code">{path}</span>}>
      <button
        type="button"
        onClick={() => onOpen?.(path)}
        className={cn(
          "inline-flex max-w-[var(--transcript-max)] items-center gap-1 rounded-[var(--radius-chip)] border border-[var(--color-line)]",
          "bg-[var(--color-elevated)] px-1.5 py-0.5 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]",
          "transition-colors hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]",
          className,
        )}
      >
        <Icon size={11} className="shrink-0 opacity-70" />
        <span className="truncate font-code">{name}</span>
      </button>
    </Tip>
  );
}

