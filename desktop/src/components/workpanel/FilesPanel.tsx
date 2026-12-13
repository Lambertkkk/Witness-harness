import { ChevronRight, File, Folder, FolderOpen, FolderTree, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { useHarness } from "../../state/store";
import { EmptyState } from "../../ui/composites/EmptyState";
import { IconButton } from "../../ui/primitives/IconButton";
import { DockHead } from "./DockHead";

interface TreeNode {
  name: string;
  path: string;
  children?: TreeNode[];
}

/**
 * Derives a tree from changed paths plus the workspace root, so the panel is
 * useful without a full filesystem listing RPC.
 */
function buildTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [] };
  for (const p of paths) {
    const parts = p.split(/[\\/]/).filter(Boolean);
    let cursor = root;
    parts.forEach((part, i) => {
      const isLeaf = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join("/");
      let child = cursor.children?.find((c) => c.name === part);
      if (!child) {
        child = { name: part, path, ...(isLeaf ? {} : { children: [] }) };
        cursor.children?.push(child);
      }
      if (!isLeaf) cursor = child;
    });
  }
  const sortRec = (n: TreeNode) => {
    n.children?.sort((a, b) => {
      const aDir = Boolean(a.children);
      const bDir = Boolean(b.children);
      if (aDir !== bDir) return aDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    n.children?.forEach(sortRec);
  };
  sortRec(root);
  return root.children ?? [];
}

/** Paths of the first `depth` directory levels, so the tree opens pre-expanded. */
function initialExpanded(nodes: TreeNode[], depth: number): Set<string> {
  const out = new Set<string>();
  const walk = (list: TreeNode[], level: number) => {
    if (level >= depth) return;
    for (const n of list) {
      if (!n.children) continue;
      out.add(n.path);
      walk(n.children, level + 1);
    }
  };
  walk(nodes, 0);
  return out;
}

export function FilesPanel({ onLeafClick }: { onLeafClick?: (path: string) => void }) {
  const { state, adapter } = useHarness();
  const session = state.activeId ? state.sessions[state.activeId] : undefined;
  const diffPaths = useMemo(
    () => (session?.diff ?? []).map((f) => f.path),
    [session?.diff],
  );

  // Prefer the adapter's real workspace listing; fall back to changed
  // paths when search is unavailable (older servers / offline).
  const [allFiles, setAllFiles] = useState<string[]>([]);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    adapter
      .listFiles?.(session?.cwd)
      .then((f) => {
        // Always replace (even with []): keeping the previous
        // workspace's list on an empty result showed the wrong tree
        // after switching sessions.
        if (alive) setAllFiles(f);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [adapter, state.activeId, nonce]);

  const paths = allFiles.length ? allFiles : diffPaths;
  const diffSet = useMemo(() => new Set(diffPaths), [diffPaths]);

  const tree = useMemo(() => buildTree(paths), [paths]);
  // v2 §3: the tree opens two levels deep by default. Seed lazily:
  // the first frame's tree is empty (async list), so a mount-time
  // initializer only ever saw an empty tree and never expanded.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const seededRef = useRef(false);
  useEffect(() => {
    if (!seededRef.current && tree.length > 0) {
      seededRef.current = true;
      setExpanded(initialExpanded(tree, 2));
    }
  }, [tree]);

  const head = (
    <DockHead
      meta={
        <span className="text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
          工作区 · {paths.length} 个文件
        </span>
      }
      actions={
        <IconButton
          label="重新扫描工作区文件"
          icon={RefreshCw}
          iconSize="sm"
          onClick={() => setNonce((n) => n + 1)}
        />
      }
    />
  );

  if (!tree.length) {
    return (
      <div className="flex h-full flex-col">
        {head}
        <div className="flex min-h-0 flex-1 flex-col">
          <EmptyState
            icon={FolderTree}
            text={state.connection === "open" ? "工作区内暂无文件" : "本地服务未连接，连接恢复后将自动读取文件树"}
            action="重新扫描"
            onAction={() => setNonce((n) => n + 1)}
          />
        </div>
      </div>
    );
  }

  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const render = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((n) => {
      const isDir = Boolean(n.children);
      const open = expanded.has(n.path);
      return (
        <div key={n.path}>
          <button
            type="button"
            onClick={() => {
              if (isDir) toggle(n.path);
              else onLeafClick?.(n.path);
            }}
            className="flex w-full items-center gap-1.5 rounded-[var(--sidebar-item-radius)] py-1 pr-2 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
            style={{ minHeight: 26, paddingLeft: 6 + depth * 12 }}
          >
            {isDir ? (
              <ChevronRight
                size={16}
                strokeWidth={1.5}
                className={cn(
                  "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
                  open && "rotate-90",
                )}
              />
            ) : (
              <span className="w-[var(--icon-size)] shrink-0" />
            )}
            {isDir ? (
              open ? (
                <FolderOpen size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
              ) : (
                <Folder size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
              )
            ) : (
              <File size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
            )}
            <span
              className={cn(
                "min-w-0 flex-1 truncate font-code text-[length:var(--font-size-meta)]",
                !isDir && diffSet.has(n.path)
                  ? "text-[var(--color-primary)]"
                  : "text-[var(--color-secondary)]",
                isDir && "font-medium",
              )}
            >
              {n.name}
            </span>
            {!isDir && diffSet.has(n.path) && (
              <span
                aria-label="有未提交变更"
                title="有变更，点开看 diff"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-warning)]"
              />
            )}
          </button>
          {isDir && open && n.children && <div>{render(n.children, depth + 1)}</div>}
        </div>
      );
    });

  return (
    <div className="flex h-full flex-col">
      {head}
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">{render(tree)}</div>
    </div>
  );
}
