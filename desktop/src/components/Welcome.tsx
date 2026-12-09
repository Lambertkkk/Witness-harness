import {
  ArrowUp,
  Bug,
  ChevronDown,
  FileText,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Globe,
  Layers,
  Monitor,
  Plus,
  Shield,
  Terminal,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useHarness } from "../state/store";
import { usePromptHistory } from "../hooks/usePromptHistory";
import { estimateTokens, formatTokens } from "../lib/format";
import { cn } from "../lib/cn";
import { IconButton } from "../ui/primitives/IconButton";
import { Logo } from "../ui/primitives/Logo";
import { MODELS } from "./topbar/ModelPicker";

/**
 * First-run surface.
 *
 * One visual centre, top to bottom: emblem → one headline → a full-size
 * composer with a single toolbar row → the workspace context line → a row
 * of capability chips → recent projects as plain rows. No marketing copy,
 * no fake thumbnails, no second explanation of what the layout already
 * shows. The dock is hidden while this screen is up (see App), so the
 * composer gets the whole canvas width.
 */
export function Welcome() {
  const { state, adapter } = useHarness();
  const [value, setValue] = useState("");
  const [model, setModel] = useState(MODELS[0].id);
  const [permission, setPermission] = useState("Agent");
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const { push: pushHistory, recall, navIndex } = usePromptHistory();

  const tokens = estimateTokens(value);
  const canSend = value.trim().length > 0;

  // Recent projects come from real session state, not literals.
  const projects = useMemo(() => {
    const byProject = new Map<string, { count: number; last: number; cwd: string }>();
    for (const id of state.order) {
      const s = state.sessions[id];
      if (!s) continue;
      const prev = byProject.get(s.project);
      byProject.set(s.project, {
        count: (prev?.count ?? 0) + 1,
        last: Math.max(prev?.last ?? 0, s.updatedAt),
        cwd: s.cwd,
      });
    }
    return [...byProject.entries()]
      .sort((a, b) => b[1].last - a[1].last)
      .slice(0, 3)
      .map(([name, meta]) => ({ name, ...meta }));
  }, [state.order, state.sessions]);

  const submit = () => {
    const text = value.trim();
    if (!text) return;
    adapter.sendPrompt(text, []);
    pushHistory(text);
    setValue("");
  };

  const insertMention = () => {
    setValue((v) => {
      if (!v) return "@";
      return v.endsWith("@") || /\s@[\w./-]*$/.test(v) ? v : `${v} @`;
    });
    areaRef.current?.focus();
  };

  const capabilities = [
    { icon: Layers, label: "重构" },
    { icon: Terminal, label: "跑测试" },
    { icon: GitBranch, label: "查改动" },
    { icon: Bug, label: "修 bug" },
    { icon: Globe, label: "读仓库" },
    { icon: FileText, label: "写文档" },
  ];

  return (
    <div className="flex h-full flex-col items-center justify-center overflow-y-auto px-6 py-10">
      <div className="w-full max-w-[var(--welcome-max)] -mt-8">
        {/* emblem: one restrained mark, no mascot, no brand copy */}
        <div className="mb-6 flex justify-center">
          <Logo className="h-11 w-11 text-[var(--color-primary)]" />
        </div>

        <h1 className="m-0 mb-6 text-center text-[length:var(--font-size-hero)] font-semibold leading-tight tracking-tight text-[var(--color-primary)]">
          描述你要改的东西，我来动手
        </h1>

        {/* composer: textarea + one toolbar row */}
        <div className="rounded-[var(--radius-composer)] border border-[var(--color-line)] bg-[var(--color-composer)] shadow-[var(--shadow-card)]">
          <textarea
            ref={areaRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                const caret = e.currentTarget.selectionStart ?? 0;
                const shouldRecall =
                  e.key === "ArrowDown" ? navIndex !== null : navIndex !== null || caret === 0;
                if (shouldRecall) {
                  const next = recall(e.key === "ArrowUp" ? -1 : 1, value);
                  if (next !== null) {
                    e.preventDefault();
                    setValue(next);
                    return;
                  }
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                submit();
              }
            }}
            rows={2}
            autoFocus
            aria-label="输入任务"
            placeholder="描述任务，@ 引用文件、文件夹"
            className="block min-h-16 w-full resize-none bg-transparent px-4 pt-4 text-[length:var(--font-size-body)] leading-relaxed text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:outline-none"
          />

          <div className="flex items-center gap-1 px-3 pb-3">
            <IconButton
              label="引用文件"
              icon={Plus}
              className="rounded-full"
              onClick={insertMention}
            />
            <button
              type="button"
              onClick={() =>
                setPermission((p) => (p === "Agent" ? "Full Access" : p === "Full Access" ? "Chat" : "Agent"))
              }
              title="权限模式"
              className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--color-line)] px-2.5 text-[length:var(--font-size-meta)] text-[var(--color-secondary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
            >
              <Shield size={14} strokeWidth={1.5} />
              {permission}
            </button>

            <span className="ml-auto flex shrink-0 items-center gap-1">
              {tokens > 0 && (
                <span className="mr-1 whitespace-nowrap font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                  {formatTokens(tokens)} tok
                </span>
              )}
              <button
                type="button"
                onClick={() =>
                  setModel((m) => {
                    const i = MODELS.findIndex((x) => x.id === m);
                    return MODELS[(i + 1) % MODELS.length].id;
                  })
                }
                title="模型"
                className="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
              >
                <span className="font-medium text-[var(--color-primary)]">
                  {MODELS.find((x) => x.id === model)?.label ?? model}
                </span>
                {model === MODELS[0].id && (
                  <span className="text-[var(--color-muted)]">default</span>
                )}
                <ChevronDown size={12} strokeWidth={1.5} className="opacity-60" />
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="发送"
                title="发送"
                className={cn(
                  "grid h-8 w-8 shrink-0 place-items-center rounded-full transition-colors duration-[var(--dur-fast)]",
                  canSend
                    ? "bg-[var(--color-accent)] text-[var(--color-base)] hover:opacity-90"
                    : "bg-[var(--color-active)] text-[var(--color-secondary)]",
                )}
              >
                <ArrowUp size={16} strokeWidth={2} />
              </button>
            </span>
          </div>
        </div>

        {/* workspace context line */}
        <div className="mt-3 flex items-center gap-4 px-1 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
          <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
            <FolderOpen size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-secondary)]" />
            <span className="truncate">{projects[0]?.name ?? "当前工作区"}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <Monitor size={14} strokeWidth={1.5} className="shrink-0 text-[var(--color-secondary)]" />
            本地
          </span>
          <span className="ml-auto hidden shrink-0 whitespace-nowrap text-[length:var(--font-size-caption)] text-[var(--color-muted)] sm:block">
            Enter 发送 · Shift+Enter 换行
          </span>
        </div>

        {/* capability chips */}
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {capabilities.map(({ icon: Icon, label }) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                setValue(`${label}：`);
                areaRef.current?.focus();
              }}
              className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-pill)] border border-[var(--color-line-strong)] bg-transparent px-3.5 text-[length:var(--font-size-meta)] text-[var(--color-primary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
            >
              <Icon size={14} strokeWidth={1.5} />
              {label}
            </button>
          ))}
        </div>

        {/* recent projects: plain rows, no cards, no fake thumbnails */}
        {projects.length > 0 && (
          <div className="mt-10">
            <div className="mb-1 px-2.5 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
              最近项目
            </div>
            <div className="flex flex-col">
              {projects.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => {
                    setValue(`概述 ${p.name} 的结构和主要模块。`);
                    areaRef.current?.focus();
                  }}
                  className="flex h-9 w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
                >
                  <FolderGit2 size={15} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                  <span className="truncate text-[length:var(--font-size-body)] text-[var(--color-primary)]">
                    {p.name}
                  </span>
                  {p.cwd && (
                    <span
                      className="hidden min-w-0 truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)] lg:block"
                      title={p.cwd}
                    >
                      {p.cwd.split(/[\\/]/).at(-1)}
                    </span>
                  )}
                  <span className="ml-auto shrink-0 whitespace-nowrap text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                    {p.count} 个会话
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
