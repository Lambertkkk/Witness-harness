import {
  ArrowUpRight,
  ChevronDown,
  Copy,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  FolderOpen,
  PlusCircle,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { FilesNode } from "../../types/harness";
import { copyText } from "../../lib/clipboard";
import { openPreview } from "../../lib/previewBridge";
import { useHarness } from "../../state/store";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

const TEXT_EXTS = new Set([
  "md", "markdown", "txt", "log", "json", "js", "ts", "tsx", "jsx", "mjs",
  "cjs", "py", "java", "go", "rs", "c", "cpp", "h", "hpp", "css", "html",
  "xml", "yaml", "yml", "toml", "sh", "ps1", "sql", "csv",
]);

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function iconForExt(ext: string): LucideIcon {
  if (ext === "md" || ext === "markdown" || ext === "txt" || ext === "log") return FileText;
  if (ext === "pdf" || ext === "doc" || ext === "docx" || ext === "rtf" || ext === "odt") return FileType;
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"].includes(ext)) return FileImage;
  if (["mp4", "mov", "mkv", "webm", "avi"].includes(ext)) return FileVideo;
  if (["mp3", "wav", "flac", "ogg"].includes(ext)) return FileAudio;
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return FileArchive;
  if (["xls", "xlsx", "csv"].includes(ext)) return FileSpreadsheet;
  if (TEXT_EXTS.has(ext)) return FileCode;
  return File;
}

function isAbsolutePath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\") || p.startsWith("/");
}

function toAbsolute(path: string, cwd?: string): string {
  if (isAbsolutePath(path)) return path;
  if (!cwd) return path;
  const sep = cwd.includes("\\") ? "\\" : "/";
  return `${cwd.replace(/[\\/]+$/, "")}${sep}${path.replace(/^[\\/]+/, "")}`;
}

function FileRow({ path }: { path: string }) {
  const { state } = useHarness();
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const ext = extOf(name);
  const Icon = iconForExt(ext);
  const cwd = state.activeId ? state.sessions[state.activeId]?.cwd : undefined;
  // Final-product card subtitle is just the type label (MD/PPTX/…),
  // matching the reference deliverable card — content previews live
  // in the preview panel, not under the filename.
  const sub = ext ? ext.toUpperCase() : "文件";

  const absPath = toAbsolute(path, cwd);
  const openExternal = () => {
    // A still-relative path would resolve against the APP's cwd —
    // refuse instead of opening the wrong file.
    if (!isAbsolutePath(absPath)) {
      toast.error("无法定位文件路径");
      return;
    }
    void window.witness?.openPath?.(absPath);
  };
  const copyPath = () => {
    if (!isAbsolutePath(absPath)) {
      toast.error("无法定位文件路径");
      return;
    }
    void copyText(absPath).then((ok) =>
      ok ? toast.success("已复制文件路径") : toast.error("复制失败"),
    );
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="button"
          tabIndex={0}
          title={path}
          onClick={() => openPreview(path)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openPreview(path);
            }
          }}
          className="flex cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-3 py-2.5 transition-colors duration-[var(--dur-fast)] hover:border-[var(--color-line-strong)]"
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] text-[var(--color-secondary)]">
            <Icon size={18} strokeWidth={1.5} aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
              {name}
            </span>
            <span className="block truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              {sub}
            </span>
          </span>
          {/* Split open affordance (reference deliverable shape):
              labeled 打开文件 button + chevron menu; row click previews. */}
          <div
            className="flex shrink-0 items-center"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="打开文件"
              title="打开文件"
              onClick={() => openPreview(path)}
              className="h-8 rounded-l-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-3 text-[length:var(--font-size-body)] text-[var(--color-primary)] transition-colors hover:border-[var(--color-line-strong)]"
            >
              打开文件
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="文件操作菜单"
                  title="文件操作"
                  className="grid h-8 w-7 place-items-center rounded-r-[var(--radius-chip)] border border-l-0 border-[var(--color-line)] bg-[var(--color-canvas)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]"
                >
                  <ChevronDown size={13} strokeWidth={1.5} aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => openPreview(path)}>
                  <Eye size={13} />
                  预览文件
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={openExternal}>
                  <ArrowUpRight size={13} />
                  用默认程序打开
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    void window.witness?.revealPath?.(absPath);
                  }}
                >
                  <FolderOpen size={13} />
                  显示文件位置
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={copyPath}>
                  <Copy size={13} />
                  复制文件路径
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => openPreview(path)}>
          <Eye size={13} />
          预览文件
        </ContextMenuItem>
        <ContextMenuItem onSelect={openExternal}>
          <ArrowUpRight size={13} />
          用默认程序打开
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void window.witness?.revealPath?.(absPath);
          }}
        >
          <FolderOpen size={13} />
          显示文件位置
        </ContextMenuItem>
        <ContextMenuItem onSelect={copyPath}>
          <Copy size={13} />
          复制文件路径
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Extensions that count as the turn's actual product (documents,
 *  decks, sheets, rendered pages, images, archives). Everything else
 *  a run touches — audit/dump/build helper scripts — is intermediate
 *  work product: kept reachable, but folded away so a long PPT run
 *  doesn't bury the final .pptx under dozens of scratch .py cards. */
const DELIVERABLE_EXTS = new Set([
  "pptx", "ppt", "docx", "doc", "pdf", "xlsx", "xls", "ods", "odt",
  "md", "markdown", "html", "htm", "png", "jpg", "jpeg", "gif", "webp",
  "svg", "bmp", "avif", "ico", "zip", "csv", "tsv",
]);

const COLLAPSED_LIMIT = 3;

/** Final-product check shared with Conversation's summary-bar stats. */
export function isDeliverablePath(p: string): boolean {
  return DELIVERABLE_EXTS.has(extOf(p));
}

/** QA screenshots (computer/browser tools) are intermediate evidence,
 *  never deliverables — the inline tool row already represents them.
 *  Live files_created paths arrive workspace-relative
 *  (`.harness\screenshots\computer-….jpg`, no leading separator), so
 *  match on normalized segments, not a leading-slash regex. Anything
 *  under the harness's own .harness/ runtime dir is excluded too. */
function isScreenshotPath(p: string): boolean {
  const norm = p.replace(/\\/g, "/");
  const base = norm.split("/").filter(Boolean).at(-1) ?? norm;
  if (norm.startsWith(".harness/") || norm.includes("/.harness/")) return true;
  if (/(^|\/)screenshots\//i.test(norm)) return true;
  return /^(computer|browser)-\d{4}-/i.test(base);
}

/**
 * Inline deliverable card(s) at the end of a turn: type icon, name,
 * and the file's first line as a subtitle (mirrors the reference
 * client's end-of-turn file card). Clicking previews; right-click
 * offers preview / open-with-default / reveal / copy-path.
 *
 * Display policy: only final products get cards. Bursts with no
 * deliverable render nothing (intermediates already showed inline
 * as tool rows); when a deliverable exists, intermediates from the
 * same burst fold behind an expander — presentational only, files
 * are never deleted.
 */
export function FilesCardList({
  paths,
  stats,
}: {
  paths: string[];
  /** Turn totals for the reference-style summary bar under the final
   *  product cards (created count + line diffs). Omitted → no bar. */
  stats?: { added: number; removed: number; count: number };
}) {
  const [expanded, setExpanded] = useState(false);
  const clean = [
    ...new Set(paths.filter((p) => p.trim().length > 0 && !isScreenshotPath(p))),
  ];
  if (clean.length === 0) return null;
  const deliverables = clean.filter((p) => DELIVERABLE_EXTS.has(extOf(p)));
  // No final product in this burst → no card at all. Intermediate
  // files (scripts, dumps, screenshots) already appear inline as
  // tool rows where they were created; a big end-of-turn card for
  // them is exactly the repeated popup the user asked to remove.
  if (deliverables.length === 0) return null;
  const ordered = [
    ...deliverables,
    ...clean.filter((p) => !DELIVERABLE_EXTS.has(extOf(p))),
  ];
  const visible = expanded ? ordered : deliverables;
  const hiddenCount = ordered.length - visible.length;
  return (
    // mt-3 restores breathing room after the preceding message's
    // actions row, whose -mb-3 pull otherwise cancels the column
    // gap and glues the card stack to the timestamp line.
    <div className="mt-3 flex w-full max-w-3xl flex-col gap-2.5">
      {visible.map((path) => (
        <FileRow key={path} path={path} />
      ))}
      {stats && deliverables.length > 0 && (
        <div className="flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-3 py-2.5">
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-canvas)] text-[var(--color-secondary)]">
            <PlusCircle size={14} strokeWidth={1.5} aria-hidden />
          </span>
          <span className="text-[length:var(--font-size-body)] text-[var(--color-secondary)]">
            已创建 {stats.count} 个文件
          </span>
          <span className="flex items-center gap-1.5 font-code text-[length:var(--font-size-caption)] tabular-nums">
            <span className="text-[var(--dot-running)]">+{stats.added}</span>
            <span className="text-[var(--color-del)]">−{stats.removed}</span>
          </span>
          <span aria-hidden className="h-3 w-px bg-[var(--color-line)]" />
          <button
            type="button"
            onClick={() => openPreview(deliverables[0])}
            className="rounded-[var(--radius-chip)] px-1.5 py-0.5 text-[length:var(--font-size-body)] text-[var(--color-secondary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
          >
            查看文件
          </button>
        </div>
      )}
      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="self-start rounded-[var(--radius-chip)] px-1.5 py-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-secondary)]"
        >
          {`还有 ${hiddenCount} 个中间文件，展开查看`}
        </button>
      )}
      {expanded && ordered.length > COLLAPSED_LIMIT && (
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="self-start rounded-[var(--radius-chip)] px-1.5 py-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-secondary)]"
        >
          收起中间文件
        </button>
      )}
    </div>
  );
}

export function FilesCard({ node }: { node: FilesNode }) {
  return <FilesCardList paths={node.paths} />;
}
