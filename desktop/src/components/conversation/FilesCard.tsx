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
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { FilesNode } from "../../types/harness";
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

/** First meaningful line of a text file, for the card subtitle. */
function subtitleFromContent(content: string): string | undefined {
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.replace(/^[\s#>\-*+]+/, "").trim();
    if (line) return line.length > 56 ? `${line.slice(0, 56)}…` : line;
  }
  return undefined;
}

// Subtitle lookups are per-path immutable once fetched (files in a
// finished turn don't change under the card).
const subtitleCache = new Map<string, string>();

function toAbsolute(path: string, cwd?: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\")) return path;
  if (!cwd) return path;
  return `${cwd}\\${path.replace(/\//g, "\\")}`;
}

function FileRow({ path }: { path: string }) {
  const { state, adapter } = useHarness();
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const ext = extOf(name);
  const Icon = iconForExt(ext);
  const cwd = state.activeId ? state.sessions[state.activeId]?.cwd : undefined;
  const fallbackSub = ext ? `${ext.toUpperCase()} 文件` : "文件";
  const [sub, setSub] = useState<string>(() => subtitleCache.get(path) ?? fallbackSub);

  useEffect(() => {
    if (!TEXT_EXTS.has(ext) || subtitleCache.has(path)) return;
    let alive = true;
    void adapter
      .readFile?.(path, cwd)
      .then((f) => {
        if (!alive || !f || f.kind === "binary") return;
        const line = subtitleFromContent(f.content ?? "");
        if (line) {
          subtitleCache.set(path, line);
          setSub(line);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // adapter identity is stable for the window's lifetime
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ext, cwd]);

  const absPath = toAbsolute(path, cwd);
  const openExternal = () => {
    void window.witness?.openPath?.(absPath);
  };
  const copyPath = () => {
    void navigator.clipboard
      .writeText(absPath)
      .then(() => toast.success("已复制文件路径"))
      .catch(() => toast.error("复制失败"));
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
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] text-[var(--color-secondary)]">
            <Icon size={17} strokeWidth={1.5} aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]">
              {name}
            </span>
            <span className="block truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              {sub}
            </span>
          </span>
          {/* Split open-with affordance (reference shape): default-app
              button + chevron menu; the row click itself previews. */}
          <div
            className="flex shrink-0 items-center"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="用默认程序打开"
              title="用默认程序打开"
              onClick={openExternal}
              className="grid h-7 w-7 place-items-center rounded-l-[var(--radius-chip)] border border-[var(--color-line)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]"
            >
              <ArrowUpRight size={13} strokeWidth={1.5} aria-hidden />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="文件操作菜单"
                  title="文件操作"
                  className="grid h-7 w-6 place-items-center rounded-r-[var(--radius-chip)] border border-l-0 border-[var(--color-line)] text-[var(--color-secondary)] transition-colors hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]"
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

/**
 * Inline deliverable card(s) at the end of a turn: type icon, name,
 * and the file's first line as a subtitle (mirrors the reference
 * client's end-of-turn file card). Clicking previews; right-click
 * offers preview / open-with-default / reveal / copy-path.
 *
 * Display policy: final products first; intermediate files fold
 * behind an expander (files are never deleted — the fold is purely
 * presentational, the scripts stay on disk as the run's evidence).
 */
export function FilesCardList({ paths }: { paths: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const clean = [...new Set(paths.filter((p) => p.trim().length > 0))];
  if (clean.length === 0) return null;
  const deliverables = clean.filter((p) => DELIVERABLE_EXTS.has(extOf(p)));
  const ordered =
    deliverables.length > 0
      ? [...deliverables, ...clean.filter((p) => !DELIVERABLE_EXTS.has(extOf(p)))]
      : clean;
  const visible = expanded
    ? ordered
    : deliverables.length > 0
      ? deliverables
      : ordered.slice(0, COLLAPSED_LIMIT);
  const hiddenCount = ordered.length - visible.length;
  return (
    <div className="flex w-full max-w-3xl flex-col gap-1.5">
      {visible.map((path) => (
        <FileRow key={path} path={path} />
      ))}
      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="self-start rounded-[var(--radius-chip)] px-1.5 py-1 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-secondary)]"
        >
          {deliverables.length > 0
            ? `还有 ${hiddenCount} 个中间文件，展开查看`
            : `还有 ${hiddenCount} 个文件，展开查看`}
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
