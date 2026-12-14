import { Check, Copy, ExternalLink, FileText, Pencil, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useHarnessActions } from "../../state/store";
import { IconButton } from "../../ui/primitives/IconButton";
import { Button } from "../../ui/primitives/Button";
import { EmptyState } from "../../ui/composites/EmptyState";
import { MarkdownView } from "../conversation/MarkdownView";
import { DockHead } from "./DockHead";
import type { FileReadResult } from "../../types/harness";
import { copyText } from "../../lib/clipboard";
import { formatBytes } from "../../lib/format";

/**
 * File preview surface: Markdown renders (and can be edited + saved back
 * through the confined workspace write), plain text/code shows as mono
 * text, PDFs embed via file://, images render inline, and Office/binary
 * files open externally.
 */

function toFileUrl(absPath: string): string {
  if (/^file:\/\//i.test(absPath)) return absPath;
  const slashed = absPath.replace(/\\/g, "/");
  const encoded = slashed
    .replace(/%/g, "%25")
    .replace(/ /g, "%20")
    .replace(/#/g, "%23")
    .replace(/\?/g, "%3F");
  return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
}

/** Directory of an absolute path (for the cross-workspace read
 *  fallback: deliverables often live in the workspace of the session
 *  that created them, not the currently-viewed session). */
function dirOf(p: string): string | undefined {
  if (!/^[a-zA-Z]:[\\/]/.test(p) && !p.startsWith("\\\\")) return undefined;
  const idx = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return idx > 1 ? p.slice(0, idx) : undefined;
}

function extOf(p: string): string {
  const name = baseName(p);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg"]);

export function PreviewPanel({
  path,
  cwd,
  onClose,
}: {
  path: string | null;
  cwd?: string;
  onClose: () => void;
}) {
  const { adapter } = useHarnessActions();
  const [data, setData] = useState<FileReadResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  /** Cwd the successful read actually used (may be the file's own
   *  directory via fallback) — saves must target the same root. */
  const [readCwd, setReadCwd] = useState<string | undefined>(undefined);

  // Request-sequence guard: rapid file clicks can resolve out of
  // order; without it a slow read of file A could overwrite file B's
  // preview (and then save A's content back into B).
  const loadSeqRef = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setFailed(false);
    setEditing(false);
    try {
      let result = await adapter.readFile?.(path, cwd);
      let usedCwd = cwd;
      if (!result) {
        // Cross-workspace fallback: the file may belong to another
        // session's workspace (deliverable opened from a newer
        // session). The server confines reads to the given cwd, so
        // retry rooted at the file's own directory.
        const dir = dirOf(path);
        if (dir && dir !== cwd) {
          result = await adapter.readFile?.(path, dir);
          if (result) usedCwd = dir;
        }
      }
      if (seq !== loadSeqRef.current) return;
      if (!result) {
        setFailed(true);
        setData(null);
        setReadCwd(undefined);
      } else {
        setData(result);
        setReadCwd(usedCwd);
      }
    } catch {
      if (seq !== loadSeqRef.current) return;
      setFailed(true);
      setData(null);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [adapter, path, cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  const openExternal = async () => {
    if (!data) return;
    const err = await window.witness?.openPath?.(data.absPath);
    if (err) toast.error(`打开失败：${err}`);
  };

  const copyPath = async () => {
    if (!data) return;
    if (await copyText(data.absPath)) {
      toast.success("路径已复制");
    } else {
      toast.error("复制失败");
    }
  };

  const save = async () => {
    if (!path) return;
    // Defense in depth (the edit button is also hidden): a truncated
    // read holds only the first chunk — saving it would shrink the file.
    if (data?.truncated) {
      toast.error("文件过大已截断，无法在预览中编辑保存");
      return;
    }
    setSaving(true);
    const ok =
      (await adapter.writeFile?.(path, readCwd ?? cwd, draft).catch(() => false)) ?? false;
    setSaving(false);
    if (ok) {
      toast.success("已保存");
      setEditing(false);
      if (data) setData({ ...data, content: draft });
    } else {
      toast.error("保存失败：文件不可写或不在工作区内");
    }
  };

  const ext = path ? extOf(path) : "";
  const isMarkdown = MARKDOWN_EXTS.has(ext);
  // `image` kind from the server; the ext check covers binary-kind
  // fallback so JPG/PNG deliverables always preview inline.
  const isImage = IMAGE_EXTS.has(ext) && data?.kind !== "text";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DockHead
        meta={
          path ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)]" title={path}>
                {baseName(path)}
              </span>
              {ext && (
                <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1 font-code text-[length:var(--font-size-caption)] uppercase text-[var(--color-muted)]">
                  {ext}
                </span>
              )}
              {data && (
                <span className="shrink-0 font-code text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                  {formatBytes(data.size)}
                </span>
              )}
            </span>
          ) : (
            <span className="text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
              文件预览
            </span>
          )
        }
        actions={
          <>
            {data?.kind === "text" && !data.truncated && !editing && (
              <IconButton label="编辑文件" icon={Pencil} iconSize="sm" onClick={() => { setDraft(data.content ?? ""); setEditing(true); }} />
            )}
            {editing && (
              <Button size="sm" variant="primary" disabled={saving} onClick={() => void save()}>
                <Check size={13} strokeWidth={1.5} />
                {saving ? "保存中…" : "保存"}
              </Button>
            )}
            {data && (
              <>
                <IconButton label="在系统中打开" icon={ExternalLink} iconSize="sm" onClick={() => void openExternal()} />
                <IconButton label="复制文件路径" icon={Copy} iconSize="sm" onClick={() => void copyPath()} />
              </>
            )}
            {path && <IconButton label="关闭预览" icon={X} iconSize="sm" onClick={onClose} />}
          </>
        }
      />

      <div className="flex min-h-0 flex-1 flex-col">
        {!path ? (
          <EmptyState
            icon={FileText}
            text="从「文件」或「交付物」中选择一个文件，在这里预览。Markdown 可直接编辑保存，PDF 与图片内嵌查看，Word 等在系统应用中打开。"
          />
        ) : loading ? (
          <p className="m-0 px-3 py-6 text-center text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
            正在读取 {baseName(path)}…
          </p>
        ) : failed || !data ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center">
            <span className="grid h-11 w-11 place-items-center rounded-full border border-[var(--color-line)] bg-[var(--color-elevated)]">
              <FileText size={18} strokeWidth={1.5} aria-hidden className="text-[var(--color-muted)]" />
            </span>
            <p className="m-0 max-w-80 text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-muted)]">
              文件不存在，或不在当前工作区内（预览仅限工作区文件）。
            </p>
            <p className="m-0 max-w-full truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]" title={path}>
              {path}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => void load()}>
                重新读取
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={async () => {
                  const err = await window.witness?.openPath?.(path).catch(() => "打开失败");
                  if (err) toast.error(`打开失败：${err}`);
                }}
              >
                用外部应用打开
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={async () => {
                  await window.witness?.revealPath?.(path).catch(() => undefined);
                }}
              >
                在文件夹中显示
              </Button>
            </div>
          </div>
        ) : editing ? (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="编辑文件内容"
            spellCheck={false}
            className="min-h-0 flex-1 resize-none bg-transparent px-3 py-2.5 font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-primary)] focus:outline-none"
          />
        ) : isImage ? (
          <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto p-3">
            <img
              src={toFileUrl(data.absPath)}
              alt={baseName(path)}
              title="点击在系统应用中打开"
              onClick={() => void openExternal()}
              className="h-auto max-w-full cursor-pointer object-contain"
            />
          </div>
        ) : data.kind === "pdf" ? (
          <iframe
            src={toFileUrl(data.absPath)}
            title={baseName(path)}
            className="h-full w-full flex-1 border-0 bg-white"
          />
        ) : data.kind === "docx" && data.content ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <p className="m-0 border-b border-[var(--color-line)] px-3 py-1.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
              已提取正文（表格与图片请在 Word 中查看）
            </p>
            <pre className="m-0 whitespace-pre-wrap break-words px-3 py-2.5 text-[length:var(--font-size-body)] leading-relaxed text-[var(--color-primary)]">
              {data.content}
            </pre>
          </div>
        ) : data.kind === "text" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {data.truncated && (
              <p className="m-0 border-b border-[var(--color-line)] px-3 py-1.5 text-[length:var(--font-size-caption)] text-[var(--color-warning)]">
                文件较大，仅显示前 {formatBytes(data.content?.length ?? 0)}（共 {formatBytes(data.size)}）
              </p>
            )}
            {isMarkdown ? (
              <div className="px-4 py-3 text-[length:var(--font-size-prose)] leading-[var(--line-height-prose)] text-[var(--color-primary)]">
                <MarkdownView text={data.content ?? ""} />
              </div>
            ) : (
              <pre className="m-0 whitespace-pre-wrap break-words px-3 py-2.5 font-code text-[length:var(--code-font-size)] leading-[var(--code-line-height)] text-[var(--color-secondary)]">
                {data.content ?? ""}
              </pre>
            )}
          </div>
        ) : (
          <EmptyState
            icon={FileText}
            text={
              data.kind === "docx"
                ? "Word 文档无法内嵌渲染，点击下方在系统 Word 中打开（修改后可在此重新预览到最新版）。"
                : "该文件类型无法内嵌预览，点击下方在系统默认应用中打开。"
            }
            action="打开文件"
            onAction={() => void openExternal()}
          />
        )}
      </div>
    </div>
  );
}
