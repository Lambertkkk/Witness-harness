import {
  ALargeSmall,
  AlignJustify,
  Archive,
  ArrowLeft,
  Camera,
  Check,
  ChevronDown,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Feather,
  FolderOpen,
  Globe,
  GraduationCap,
  Hash,
  Info,
  Keyboard,
  KeyRound,
  Languages,
  Mic,
  PanelBottom,
  PanelRight,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  SunMoon,
  Terminal,
  Type,
  User,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { getProfileName, setProfileName } from "../../lib/profile";
import {
  getApiKey,
  getProviderBaseURL,
  PROVIDERS_FRONTEND,
  setApiKey,
  type ApprovalRule,
} from "../../lib/models";
import { Button } from "../../ui/primitives/Button";
import { cn } from "../../lib/cn";
import { formatRelative } from "../../lib/format";
import { IS_ELECTRON } from "../../lib/electron";
import {
  addCustomModel,
  mergeProviderModels,
  removeCustomModel,
  useCustomModels,
} from "../../lib/customModels";
import { markProviderConfigured, useConfiguredProviders } from "../../lib/modelConfig";
import { usePluginProviders } from "../../lib/pluginProviders";
import { useHarness, useHarnessActions } from "../../state/store";
import { modLabel } from "../../hooks/useKeyboard";
import { readVoiceSettings, writeVoiceSettings } from "../../hooks/useVoiceInput";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { Select as UiSelect } from "../ui/select";
import { Segmented } from "../../ui/primitives/Segmented";
import type { TerminalPlacement } from "../workpanel/TerminalPanel";

/** Inset fields inside the elevated connection panel (canvas wells). */
const FIELD_INPUT_CLASS =
  "h-8 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-2.5 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none";

const UI_FONTS = ["Inter", "Noto Sans SC", "Microsoft YaHei", "系统默认"];
const CODE_FONTS = ["JetBrains Mono", "Cascadia Code", "Consolas", "ui-monospace"];

type SettingsPageId = "general" | "appearance" | "model" | "rules" | "shortcuts" | "archived";

const SHORTCUTS: Array<{ keys: string; desc: string }> = [
  { keys: `${modLabel}+K`, desc: "命令面板" },
  { keys: `${modLabel}+\\`, desc: "折叠侧栏" },
  { keys: `${modLabel}+Alt+G`, desc: "当前会话重命名" },
  { keys: `${modLabel}+Shift+U`, desc: "当前会话标为未读/已读" },
  { keys: `${modLabel}+Alt+F`, desc: "当前会话分叉" },
  { keys: `${modLabel}+Shift+A`, desc: "当前会话归档/取消归档" },
  { keys: "Enter", desc: "发送" },
  { keys: "Shift+Enter", desc: "换行" },
  { keys: "@", desc: "引用文件" },
  { keys: "/", desc: "命令" },
  { keys: "Esc", desc: "中断运行 / 关闭浮层" },
];

/**
 * Full-window settings surface (reference shape): grouped left rail
 * with search, content pages built from section cards + setting rows.
 * Every control here is wired to a real preference — no decorative
 * entries. Replaces the old modal dialog entirely.
 */
export function SettingsPage({
  open,
  onClose,
  terminalPlacement,
  onTerminalPlacementChange,
}: {
  /** The page stays mounted (hidden) after first open; drafts/rules
   *  resync on each transition to open. */
  open: boolean;
  onClose: () => void;
  terminalPlacement?: TerminalPlacement;
  onTerminalPlacementChange?: (where: TerminalPlacement) => void;
}) {
  const { state, dispatch, adapter } = useHarness();
  const [page, setPage] = useState<SettingsPageId>("general");
  const [query, setQuery] = useState("");

  const [rules, setRules] = useState<ApprovalRule[]>([]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    adapter
      .listApprovalRules?.()
      .then((r) => {
        if (alive) setRules(r);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, adapter]);

  const archivedSessions = useMemo(
    () =>
      Object.values(state.sessions)
        .filter((s) => s.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [state.sessions],
  );

  const badges: Partial<Record<SettingsPageId, number>> = {
    rules: rules.length || undefined,
    archived: archivedSessions.length || undefined,
  };

  const navGroups: Array<{
    title: string;
    items: Array<{ id: SettingsPageId; label: string; icon: LucideIcon }>;
  }> = [
    {
      title: "偏好",
      items: [
        { id: "general", label: "通用", icon: SlidersHorizontal },
        { id: "appearance", label: "外观", icon: SunMoon },
        { id: "shortcuts", label: "快捷键", icon: Keyboard },
      ],
    },
    {
      title: "模型",
      items: [
        { id: "model", label: "模型服务", icon: Cpu },
        { id: "rules", label: "审批规则", icon: ShieldCheck },
      ],
    },
    {
      title: "归档",
      items: [{ id: "archived", label: "已归档会话", icon: Archive }],
    },
  ];
  const q = query.trim().toLowerCase();
  const visibleGroups = navGroups
    .map((g) => ({
      title: g.title,
      items: q ? g.items.filter((i) => i.label.toLowerCase().includes(q)) : g.items,
    }))
    .filter((g) => g.items.length > 0);

  const pageTitles: Record<SettingsPageId, string> = {
    general: "通用",
    appearance: "外观",
    model: "模型服务",
    rules: "审批规则",
    shortcuts: "快捷键",
    archived: "已归档会话",
  };

  return (
    <div className="flex h-full min-h-0 flex-1 bg-[var(--color-canvas)] text-[var(--color-primary)]">
      {/* Left rail: back, search, grouped nav. */}
      <nav
        aria-label="设置分类"
        className="flex w-60 shrink-0 flex-col border-r border-[var(--color-line)] bg-[var(--color-sidebar)]"
      >
        <div className="drag flex flex-col gap-2 px-3 pb-2 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="no-drag flex items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[length:var(--font-size-body)] text-[var(--color-secondary)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
          >
            <ArrowLeft size={15} strokeWidth={1.5} aria-hidden />
            返回应用
          </button>
          <div className="no-drag relative">
            <Search
              size={13}
              strokeWidth={1.5}
              aria-hidden
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-muted)]"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索设置…"
              aria-label="搜索设置"
              className="h-8 w-full rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] pl-8 pr-2 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
            />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {visibleGroups.map((group) => (
            <div key={group.title} className="mb-3">
              <div className="px-2 pb-1 pt-2 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                {group.title}
              </div>
              {group.items.map(({ id, label, icon: Icon }) => {
                const active = page === id;
                const badge = badges[id];
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? "true" : undefined}
                    onClick={() => setPage(id)}
                    className={cn(
                      "flex h-8 w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-left text-[length:var(--font-size-body)] transition-colors duration-[var(--dur-fast)]",
                      active
                        ? "bg-[var(--color-hover)] font-medium text-[var(--color-primary)]"
                        : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]",
                    )}
                  >
                    <Icon
                      size={15}
                      strokeWidth={1.5}
                      className={active ? "text-[var(--color-primary)]" : "text-[var(--color-muted)]"}
                    />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    {badge !== undefined && (
                      <span className="shrink-0 tabular-nums text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          {visibleGroups.length === 0 && (
            <p className="m-0 px-2 py-3 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
              没有匹配的设置项
            </p>
          )}
        </div>
      </nav>

      {/* Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          className={cn(
            "drag flex shrink-0 items-center gap-3 px-8 pb-2 pt-5",
            IS_ELECTRON && "pr-36",
          )}
        >
          <h2 className="m-0 text-[length:var(--font-size-section)] font-semibold">
            {pageTitles[page]}
          </h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-12">
          <div className="w-full max-w-3xl">
            {page === "general" && (
              <GeneralPage
                open={open}
                terminalPlacement={terminalPlacement}
                onTerminalPlacementChange={onTerminalPlacementChange}
              />
            )}
            {page === "appearance" && <AppearancePage />}
            {page === "model" && <ModelPage open={open} />}
            {page === "rules" && (
              <RulesPage rules={rules} onRevoke={(key) => setRules((rs) => rs.filter((r) => r.key !== key))} />
            )}
            {page === "shortcuts" && (
              <Section title="快捷键">
                <Card>
                  {SHORTCUTS.map((s, i) => (
                    <Row key={s.keys} divided={i > 0}>
                      <RowText label={s.desc} />
                      <kbd className="shrink-0 rounded-[var(--radius-tiny)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-1.5 py-0.5 font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]">
                        {s.keys}
                      </kbd>
                    </Row>
                  ))}
                </Card>
              </Section>
            )}
            {page === "archived" && (
              <ArchivedPage
                sessions={archivedSessions}
                onOpen={(id) => {
                  // Same-id guard (the SessionRow bug class): opening
                  // the already-active session must not clear+resume it.
                  if (id !== state.activeId) {
                    dispatch({ type: "ui/select_session", sessionId: id });
                    dispatch({ type: "ui/clear_nodes" });
                    adapter.resumeSession?.(id);
                  }
                  onClose();
                }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shared building blocks                                              */
/* ------------------------------------------------------------------ */

function Section({
  title,
  desc,
  meta,
  children,
}: {
  title: string;
  desc?: React.ReactNode;
  meta?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-7 first:mt-2">
      <div className="mb-2.5 flex items-baseline gap-2">
        <h3 className="m-0 text-[length:var(--font-size-body)] font-semibold text-[var(--color-primary)]">
          {title}
        </h3>
        {meta && (
          <span className="ml-auto truncate text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
            {meta}
          </span>
        )}
      </div>
      {desc && (
        <p className="m-0 -mt-1 mb-2.5 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
          {desc}
        </p>
      )}
      {children}
    </section>
  );
}

/** Grouped card container (reference settings rows live in one card). */
function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[var(--radius-block)] border border-[var(--color-line)] bg-[var(--color-elevated)]">
      {children}
    </div>
  );
}

function Row({
  children,
  divided = false,
}: {
  children: React.ReactNode;
  divided?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-4 px-4 py-3.5",
        divided && "border-t border-[var(--color-line)]",
      )}
    >
      {children}
    </div>
  );
}

function RowText({
  label,
  desc,
  icon: Icon,
}: {
  label: React.ReactNode;
  desc?: React.ReactNode;
  icon?: LucideIcon;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2 text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
        {Icon && (
          <Icon size={15} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" aria-hidden />
        )}
        {label}
      </span>
      {desc && (
        <span className="mt-0.5 block text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-muted)]">
          {desc}
        </span>
      )}
    </span>
  );
}

/** Two-card radio choice (mode / terminal placement), reference shape. */
function OptionCards<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; icon: LucideIcon; title: string; desc: string }>;
  ariaLabel: string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="grid grid-cols-2 gap-3">
      {options.map(({ value: v, icon: Icon, title, desc }) => {
        const selected = value === v;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(v)}
            className={cn(
              "relative rounded-[var(--radius-block)] border p-4 text-left transition-colors duration-[var(--dur-fast)]",
              selected
                ? "border-[var(--color-line-strong)] bg-[var(--color-elevated)]"
                : "border-[var(--color-line)] bg-[var(--color-elevated)] hover:border-[var(--color-line-strong)]",
            )}
          >
            <span className="grid h-9 w-9 place-items-center rounded-full bg-[var(--color-hover)] text-[var(--color-secondary)]">
              <Icon size={16} strokeWidth={1.5} aria-hidden />
            </span>
            <span
              aria-hidden
              className={cn(
                "absolute right-4 top-4 grid h-4 w-4 place-items-center rounded-full border transition-colors duration-[var(--dur-fast)]",
                selected ? "border-[var(--color-accent)]" : "border-[var(--color-line-strong)]",
              )}
            >
              {selected && <span className="h-2 w-2 rounded-full bg-[var(--color-accent)]" />}
            </span>
            <span className="mt-3 block text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
              {title}
            </span>
            <span className="mt-1 block text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-muted)]">
              {desc}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 通用                                                                */
/* ------------------------------------------------------------------ */

function GeneralPage({
  open,
  terminalPlacement,
  onTerminalPlacementChange,
}: {
  open: boolean;
  terminalPlacement?: TerminalPlacement;
  onTerminalPlacementChange?: (where: TerminalPlacement) => void;
}) {
  const { state, dispatch } = useHarness();
  const [nameDraft, setNameDraft] = useState(getProfileName);
  useEffect(() => {
    if (open) setNameDraft(getProfileName());
  }, [open]);

  return (
    <>
      <Section
        title="提示词模式"
        desc="极简与专家的区别仅在系统提示词：专家模式追加一段严谨执行准则（判断、验证、工具纪律与输出规范），工具与权限不变。"
      >
        <OptionCards
          ariaLabel="提示词模式"
          value={state.modeId === "expert" ? "expert" : "minimal"}
          onChange={(v) => dispatch({ type: "ui/set_mode", modeId: v })}
          options={[
            {
              value: "minimal",
              icon: Feather,
              title: "极简模式",
              desc: "默认提示词，行为与以往一致",
            },
            {
              value: "expert",
              icon: GraduationCap,
              title: "专家模式",
              desc: "追加严谨执行准则：先定成功标准、证据验证、失败上限",
            },
          ]}
        />
      </Section>

      <Section title="本地用户">
        <Card>
          <Row>
            <RowText icon={User} label="显示名称" desc="显示在侧栏左下角与对话署名处，仅保存在本机" />
            <input
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => setProfileName(nameDraft)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              placeholder="本地用户"
              aria-label="显示名称"
              className="h-8 w-44 shrink-0 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-2.5 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
            />
          </Row>
        </Card>
      </Section>

      {onTerminalPlacementChange && (
        <Section
          title="终端位置"
          desc="终端面板在右侧工作区与底部横栏之间切换；底部栏高度可拖拽调整，选择会被记住。"
        >
          <OptionCards
            ariaLabel="终端位置"
            value={terminalPlacement ?? "dock"}
            onChange={onTerminalPlacementChange}
            options={[
              {
                value: "dock",
                icon: PanelRight,
                title: "右侧面板",
                desc: "在右侧工作区竖向打开，和浏览器、文件并列",
              },
              {
                value: "bottom",
                icon: PanelBottom,
                title: "底部面板",
                desc: "在输入框下方横向展开，像独立终端窗口",
              },
            ]}
          />
        </Section>
      )}

      <Section
        title="浏览器"
        desc="模型使用内置浏览器查网页、看截图时，是否自动把右侧浏览器面板弹出来。后台运行时模型照样能浏览和截图，只是不打扰你当前的对话画面；想看它在看什么，手动点左侧「浏览器」即可。"
      >
        <Card>
          <Row>
            <RowText
              icon={Globe}
              label="模型操作浏览器时"
              desc={state.browserAutoOpen ? "自动打开右侧面板（可观看）" : "在后台运行，不弹出面板"}
            />
            <Segmented
              ariaLabel="模型操作浏览器时"
              value={state.browserAutoOpen ? "open" : "background"}
              options={[
                { value: "background", label: "后台运行" },
                { value: "open", label: "自动打开面板" },
              ]}
              onChange={(v) =>
                dispatch({ type: "ui/set_browser_auto_open", autoOpen: v === "open" })
              }
            />
          </Row>
        </Card>
      </Section>

      <Section
        title="截图"
        desc="按 Ctrl+Alt+Shift+A（避开 QQ 的 Ctrl+Alt+A 与微信的 Alt+A，防两个截图层叠在一起）弹出区域截图：拖选范围后可以标注（矩形/画笔/箭头/马赛克）、复制到剪贴板、另存为文件或把截图钉在桌面上；Esc 取消，回车直接复制。输入框里的相机按钮随时可用。模型查看图片仍走内置浏览器后台通道，不受这个开关影响。"
      >
        <Card>
          <Row>
            <RowText
              icon={Camera}
              label="区域截图快捷键"
              desc={state.screenshotHotkey ? "Ctrl+Alt+Shift+A 已开启（被占用时自动换备用组合）" : "已关闭"}
            />
            <Segmented
              ariaLabel="区域截图快捷键"
              value={state.screenshotHotkey ? "on" : "off"}
              options={[
                { value: "on", label: "开启" },
                { value: "off", label: "关闭" },
              ]}
              onChange={(v) =>
                dispatch({ type: "ui/set_screenshot_hotkey", enabled: v === "on" })
              }
            />
          </Row>
        </Card>
      </Section>

      <VoiceSection />
    </>
  );
}

/**
 * Local dictation setup (whisper.cpp). The binary ships with the
 * installer; the 148MB base model downloads on demand. Paths left
 * blank fall back to the bundled binary / downloaded model.
 */
function VoiceSection() {
  const hasBridge = !!window.witness?.voiceTranscribe;
  const [binPath, setBinPath] = useState(() => readVoiceSettings().binPath);
  const [modelPath, setModelPath] = useState(() => readVoiceSettings().modelPath);
  const [voiceLanguage, setVoiceLanguage] = useState(() => readVoiceSettings().language);
  const [modelSize, setModelSize] = useState(() => readVoiceSettings().modelSize);
  const [status, setStatus] = useState<{
    binFound: boolean;
    modelFound: boolean;
    modelPath: string;
  } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState(0);

  const refresh = useCallback(async () => {
    const s = await window.witness
      ?.voiceStatus?.({
        ...(binPath ? { binPath } : {}),
        ...(modelPath ? { modelPath } : {}),
        modelSize,
      })
      .catch(() => undefined);
    if (s) setStatus(s);
  }, [binPath, modelPath, modelSize]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!downloading) return;
    return window.witness?.onVoiceModelProgress?.(({ received, total }) => {
      if (total > 0) setProgress(Math.min(100, Math.round((received / total) * 100)));
    });
  }, [downloading]);

  const pick = async (kind: "bin" | "model") => {
    const picked = await window.witness?.pickFile?.(kind);
    if (!picked) return;
    if (kind === "bin") {
      setBinPath(picked);
      writeVoiceSettings({ binPath: picked });
    } else {
      setModelPath(picked);
      writeVoiceSettings({ modelPath: picked });
    }
  };

  const downloadModel = async () => {
    if (!window.witness?.voiceDownloadModel) {
      toast.error("仅桌面版可下载模型");
      return;
    }
    setDownloading(true);
    setProgress(0);
    try {
      const res = await window.witness.voiceDownloadModel({ model: modelSize });
      setModelPath(res.path);
      writeVoiceSettings({ modelPath: res.path });
      toast.success("语音模型已下载");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "模型下载失败");
    } finally {
      setDownloading(false);
      void refresh();
    }
  };

  const pathInput =
    "h-8 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-2.5 font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none";

  return (
    <Section
      title="语音输入"
      desc="输入框麦克风通过本机 whisper.cpp 离线转文字（不经云端）。运行时已随安装包内置；模型用量约 148MB，点下方按钮下载。"
    >
      <Card>
        <Row>
          <RowText
            icon={Languages}
            label="识别语言"
            desc="自动会按每段录音检测中英文；中文结果始终转简体字"
          />
          <Segmented
            ariaLabel="识别语言"
            value={voiceLanguage}
            options={[
              { value: "auto", label: "自动" },
              { value: "zh", label: "中文" },
              { value: "en", label: "English" },
            ]}
            onChange={(v) => {
              const language = v as "auto" | "zh" | "en";
              setVoiceLanguage(language);
              writeVoiceSettings({ language });
            }}
          />
        </Row>
        <Row divided>
          <RowText
            icon={Mic}
            label="whisper-cli 路径"
            desc={
              status
                ? status.binFound
                  ? "已就绪"
                  : "未找到内置运行时，请指定 whisper-cli.exe 路径"
                : "留空使用内置运行时"
            }
          />
          <span className="flex shrink-0 items-center gap-1.5">
            <input
              value={binPath}
              onChange={(e) => {
                setBinPath(e.target.value);
                writeVoiceSettings({ binPath: e.target.value });
              }}
              placeholder="留空 = 内置运行时"
              aria-label="whisper-cli 路径"
              spellCheck={false}
              className={`${pathInput} w-44`}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!hasBridge}
              onClick={() => void pick("bin")}
            >
              <FolderOpen size={12} strokeWidth={1.5} aria-hidden />
              选择
            </Button>
          </span>
        </Row>
        <Row divided>
          <RowText
            icon={Cpu}
            label="模型规格"
            desc="小型版识别更准（长句/口音/噪声），转写慢约 3 倍"
          />
          <Segmented
            ariaLabel="模型规格"
            value={modelSize}
            options={[
              { value: "base", label: "基础版 · 148MB" },
              { value: "small", label: "小型版 · 488MB" },
            ]}
            onChange={(v) => {
              const size = v as "base" | "small";
              setModelSize(size);
              writeVoiceSettings({ modelSize: size });
            }}
          />
        </Row>
        <Row divided>
          <RowText
            icon={Mic}
            label="语音模型"
            desc={
              status?.modelFound
                ? "已下载，可直接转写"
                : "尚未下载，点击下方按钮下载所选规格"
            }
          />
          <span className="flex shrink-0 items-center gap-1.5">
            <input
              value={modelPath}
              onChange={(e) => {
                setModelPath(e.target.value);
                writeVoiceSettings({ modelPath: e.target.value });
              }}
              placeholder="留空 = 所选规格的默认模型"
              aria-label="语音模型路径"
              spellCheck={false}
              className={`${pathInput} w-44`}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!hasBridge}
              onClick={() => void pick("model")}
            >
              <FolderOpen size={12} strokeWidth={1.5} aria-hidden />
              选择
            </Button>
          </span>
        </Row>
        <Row divided>
          <RowText
            icon={Download}
            label={modelSize === "small" ? "下载小型版模型" : "下载基础版模型"}
            desc={
              status?.modelFound
                ? `已就绪：${status.modelPath}`
                : modelSize === "small"
                  ? "ggml-small.bin · 488MB · 下载后校验完整性"
                  : "ggml-base.bin · 148MB · 下载后校验完整性"
            }
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="shrink-0"
            disabled={!hasBridge || downloading}
            onClick={() => void downloadModel()}
          >
            {downloading ? `下载中 ${progress}%` : "下载模型"}
          </Button>
        </Row>
      </Card>
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* 外观                                                                */
/* ------------------------------------------------------------------ */

function AppearancePage() {
  const { state, dispatch } = useHarness();
  return (
    <>
      <Section title="外观">
        <Card>
          <Row>
            <div className="min-w-0 flex-1">
              <RowText
                icon={SunMoon}
                label="主题"
                desc="八档配色，点选即切换并保存"
              />
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                {(
                  [
                    { value: "dark", label: "深色" },
                    { value: "light", label: "浅色" },
                    { value: "paper", label: "纸白" },
                    { value: "swiss", label: "瑞士红" },
                    { value: "graphite", label: "石墨线" },
                    { value: "industry", label: "工业灰" },
                    { value: "grid", label: "图纸" },
                    { value: "codex", label: "Codex" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={state.theme === opt.value}
                    onClick={() => dispatch({ type: "ui/set_theme", theme: opt.value })}
                    className={cn(
                      "flex flex-col gap-1.5 rounded-[var(--radius-control)] border bg-[var(--color-elevated)] p-2 text-left transition-colors duration-[var(--dur-fast)]",
                      state.theme === opt.value
                        ? "border-[var(--color-accent)]"
                        : "border-[var(--color-line)] hover:border-[var(--color-line-strong)]",
                    )}
                  >
                    <span
                      data-theme={opt.value}
                      className="flex h-9 items-end gap-1 rounded-[var(--radius-chip)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-1.5 pb-1.5"
                    >
                      <span className="h-3.5 w-3.5 rounded-[var(--radius-tiny)] bg-[var(--color-sidebar)]" />
                      <span className="h-3.5 w-3.5 rounded-[var(--radius-tiny)] bg-[var(--color-elevated)]" />
                      <span className="ml-auto h-3.5 w-3.5 rounded-[var(--radius-tiny)] bg-[var(--color-accent)]" />
                    </span>
                    <span
                      className={cn(
                        "text-[length:var(--font-size-meta)]",
                        state.theme === opt.value
                          ? "font-medium text-[var(--color-primary)]"
                          : "text-[var(--color-secondary)]",
                      )}
                    >
                      {opt.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </Row>
          <Row divided>
            <RowText
              icon={AlignJustify}
              label="密度"
              desc="紧凑会压缩列表行高与间距，适合小窗口"
            />
            <Segmented
              ariaLabel="密度"
              value={state.density}
              options={[
                { value: "comfortable", label: "舒适" },
                { value: "compact", label: "紧凑" },
              ]}
              onChange={(v) =>
                dispatch({
                  type: "ui/set_density",
                  density: v as "comfortable" | "compact",
                })
              }
            />
          </Row>
        </Card>
      </Section>

      <Section title="字体">
        <Card>
          <Row>
            <RowText icon={Type} label="界面字体" desc="正文与控件使用的字体" />
            <UiSelect
              className="h-8 shrink-0"
              value={state.uiFont}
              options={UI_FONTS}
              ariaLabel="界面字体"
              onChange={(v) => dispatch({ type: "ui/set_fonts", uiFont: v })}
            />
          </Row>
          <Row divided>
            <RowText icon={Terminal} label="代码字体" desc="代码块、终端与路径显示的字体" />
            <UiSelect
              className="h-8 shrink-0"
              value={state.codeFont}
              options={CODE_FONTS}
              ariaLabel="代码字体"
              onChange={(v) => dispatch({ type: "ui/set_fonts", codeFont: v })}
            />
          </Row>
          <Row divided>
            <RowText
              icon={ALargeSmall}
              label="对话字体大小"
              desc="只影响对话正文与活动行；中为默认（18px）"
            />
            <Segmented
              ariaLabel="对话字体大小"
              value={state.proseSize}
              options={[
                { value: "sm", label: "小" },
                { value: "md", label: "中" },
                { value: "lg", label: "大" },
              ]}
              onChange={(v) =>
                dispatch({
                  type: "ui/set_prose_size",
                  proseSize: v as "sm" | "md" | "lg",
                })
              }
            />
          </Row>
        </Card>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 模型服务                                                            */
/* ------------------------------------------------------------------ */

function ModelPage({ open }: { open: boolean }) {
  const { state, dispatch } = useHarness();
  const pluginProviders = usePluginProviders();
  const allProviders = useMemo(
    () => [
      ...PROVIDERS_FRONTEND,
      ...pluginProviders.filter((pp) => !PROVIDERS_FRONTEND.some((fp) => fp.id === pp.id)),
    ],
    [pluginProviders],
  );
  const [providerDraft, setProviderDraft] = useState(state.providerId);
  const preset = allProviders.find((p) => p.id === providerDraft) ?? allProviders[0];
  const [modelDraft, setModelDraft] = useState(state.modelId);
  const [customModel, setCustomModel] = useState("");
  const [baseURLDraft, setBaseURLDraft] = useState(state.providerBaseURL);
  const [apiKeyDraft, setApiKeyDraft] = useState(() => getApiKey(state.providerId));
  const [showKey, setShowKey] = useState(false);
  const customs = useCustomModels();
  const configured = useConfiguredProviders();
  const configuredCount = allProviders.filter(
    (p) => configured.has(p.id) || p.authAvailable === true,
  ).length;
  const providerModels = mergeProviderModels(preset, customs);
  const defaultPreset = allProviders.find((p) => p.id === state.defaultProviderId);
  const defaultModel = defaultPreset
    ? mergeProviderModels(defaultPreset, customs).find((m) => m.id === state.defaultModelId)
    : undefined;
  // Start fully collapsed — auto-expanding the current provider made
  // Trae (the usual active provider) show expanded on every open.
  const [expandedProvider, setExpandedProvider] = useState<string | null>(null);

  // The page stays mounted while settings are hidden; resync drafts
  // from the store each time settings reopen (composer changes made
  // in between must show up here, not stale mount-time values).
  useEffect(() => {
    if (!open) return;
    setProviderDraft(state.providerId);
    setExpandedProvider(null);
    setModelDraft(state.modelId);
    setBaseURLDraft(state.providerBaseURL);
    setApiKeyDraft(getApiKey(state.providerId));
    setCustomModel("");
    // state is read at open time on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const [addOpen, setAddOpen] = useState(false);
  const [addProviderId, setAddProviderId] = useState("");
  const [addKey, setAddKey] = useState("");
  const [addBaseURL, setAddBaseURL] = useState("");
  const [addShowKey, setAddShowKey] = useState(false);

  const changeProvider = (id: string) => {
    setProviderDraft(id);
    const p = allProviders.find((x) => x.id === id);
    setModelDraft(p?.models[0]?.id ?? "");
    setCustomModel("");
    setBaseURLDraft(state.providerId === id ? state.providerBaseURL : "");
    setApiKeyDraft(getApiKey(id));
  };

  const applyModelConfig = () => {
    const modelId = customModel.trim() || modelDraft;
    if (!modelId) {
      toast.error("请先选择或填写模型 ID");
      return;
    }
    const isPluginProvider = pluginProviders.some((p) => p.id === providerDraft);
    const urlToApply = isPluginProvider
      ? baseURLDraft.trim() || preset.baseURL
      : baseURLDraft.trim();
    if (urlToApply) {
      let valid = false;
      try {
        const u = new URL(urlToApply);
        valid = u.protocol === "http:" || u.protocol === "https:";
      } catch {
        valid = false;
      }
      if (!valid) {
        toast.error("自定义 Base URL 格式不正确，请填写完整 http(s):// 地址");
        return;
      }
    }
    dispatch({
      type: "ui/set_provider_config",
      providerId: providerDraft,
      baseURL: urlToApply,
    });
    dispatch({ type: "ui/set_model", modelId });
    dispatch({ type: "ui/set_default_model", providerId: providerDraft, modelId });
    setApiKey(providerDraft, apiKeyDraft.trim());
    // Only mark configured when credentials actually exist (a key was
    // entered, a plugin local-login is available, or the provider
    // needs no key) — an empty key must not badge the provider ready.
    if (apiKeyDraft.trim() || isPluginProvider || !preset.keyEnv) {
      markProviderConfigured(providerDraft);
    }
    toast.success("模型已配置为默认，下一轮对话生效");
  };

  /** One-click default from any model row (also selects it now). */
  const setAsDefault = (providerId: string, modelId: string) => {
    const row = allProviders.find((p) => p.id === providerId);
    const isPlugin = pluginProviders.some((p) => p.id === providerId);
    const ready =
      configured.has(providerId) ||
      getApiKey(providerId).trim() !== "" ||
      row?.authAvailable === true ||
      providerId === "ollama";
    if (!ready) {
      toast.error("请先在该供应商下填写密钥并点「应用配置」，再设为默认");
      return;
    }
    dispatch({ type: "ui/set_default_model", providerId, modelId });
    dispatch({ type: "ui/set_model", modelId });
    dispatch({
      type: "ui/set_provider_config",
      providerId,
      baseURL:
        providerId === state.providerId
          ? state.providerBaseURL
          : isPlugin
            ? (row?.baseURL ?? "")
            : getProviderBaseURL(providerId),
    });
    toast.success("已设为默认模型，新会话将使用它");
  };

  const saveAddedProvider = () => {
    const id = addProviderId || preset.id;
    const p = allProviders.find((x) => x.id === id);
    if (!p) return;
    // Empty input must not wipe a stored key: setApiKey("") deletes.
    // Only overwrite when the user actually typed a new key.
    const trimmedKey = addKey.trim();
    if (trimmedKey) setApiKey(id, trimmedKey);
    markProviderConfigured(id);
    changeProvider(id);
    setApiKeyDraft(trimmedKey || getApiKey(id));
    setBaseURLDraft(addBaseURL.trim());
    setExpandedProvider(id);
    setAddOpen(false);
    setAddKey("");
    setAddBaseURL("");
    toast.success(`已保存 ${p.label} 的配置，在展开区点「应用配置」即可使用`);
  };

  return (
    <>
      <Section
        title="模型与供应商"
        desc="选择提供商，填入密钥即可使用其模型；展开可浏览该提供商的全部模型。"
        meta={`${configuredCount}/${allProviders.length} 已配置`}
      >
        <div className="mb-3">
          <Card>
            <Row>
              <RowText
                icon={Cpu}
                label="当前默认模型"
                desc={
                  state.defaultModelId
                    ? `${defaultPreset?.label ?? state.defaultProviderId} · ${defaultModel?.label ?? state.defaultModelId}。重启与新建会话沿用上次选定模型；在任意模型行点「设为默认」可更换。`
                    : "尚未设置默认模型"
                }
              />
              <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line-strong)] px-2 py-0.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                默认
              </span>
            </Row>
          </Card>
        </div>
        <div className="mb-3 flex items-center justify-end">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setAddProviderId(preset.id);
              setAddOpen(true);
            }}
          >
            添加供应商
          </Button>
        </div>
        <div className="flex flex-col gap-1.5" aria-label="服务商">
          {allProviders.map((p) => {
            const isConfigured = configured.has(p.id) || p.authAvailable === true;
            const expanded = expandedProvider === p.id && providerDraft === p.id;
            const modelCount = mergeProviderModels(p, customs).length;
            return (
              <div
                key={p.id}
                className={cn(
                  "overflow-hidden rounded-[var(--radius-block)] border transition-colors duration-[var(--dur-fast)]",
                  expanded
                    ? "border-[var(--color-line-strong)]"
                    : "border-[var(--color-line)] hover:border-[var(--color-line-strong)]",
                )}
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  title={`${p.label} · ${p.keyEnv}`}
                  onClick={() => {
                    if (expanded) {
                      setExpandedProvider(null);
                    } else {
                      changeProvider(p.id);
                      setExpandedProvider(p.id);
                    }
                  }}
                  className="flex w-full items-center gap-2 px-4 py-3 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]"
                >
                  <span className="min-w-0 flex-1 truncate text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
                    {p.label}
                  </span>
                  {p.id === "custom" && (
                    <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line)] px-1.5 py-px text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                      自定义
                    </span>
                  )}
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[length:var(--font-size-caption)]">
                    <span
                      aria-hidden
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        isConfigured ? "bg-[var(--color-success)]" : "bg-[var(--color-muted)]",
                      )}
                    />
                    <span className={isConfigured ? "text-[var(--color-secondary)]" : "text-[var(--color-muted)]"}>
                      {isConfigured ? "已配置" : "未配置"}
                    </span>
                  </span>
                  <span className="shrink-0 text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                    {modelCount} 个模型
                  </span>
                  <ChevronDown
                    size={15}
                    strokeWidth={1.5}
                    aria-hidden
                    className={cn(
                      "shrink-0 text-[var(--color-muted)] transition-transform duration-[var(--dur-fast)]",
                      expanded && "rotate-180",
                    )}
                  />
                </button>
                {expanded && (
                  <div className="border-t border-[var(--color-line)] px-4 pb-4 pt-3">
                    <div className="mb-1.5 flex items-baseline justify-between">
                      <span className="text-[length:var(--font-size-caption)] font-medium text-[var(--color-secondary)]">
                        全部模型
                      </span>
                      <span className="text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                        {providerModels.length} 个可用
                      </span>
                    </div>
                    {providerModels.length > 0 ? (
                      <div
                        className="flex max-h-56 flex-col overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-line-strong)] bg-[var(--color-base)] p-1"
                        role="radiogroup"
                        aria-label="模型"
                      >
                        {providerModels.map((m) => {
                          const selected = m.id === modelDraft && !customModel.trim();
                          const isCustom = !preset.models.some((p) => p.id === m.id);
                          return (
                            <div
                              key={m.id}
                              className={cn(
                                "flex items-center gap-2 rounded-[var(--radius-chip)] px-2 py-1.5 transition-colors duration-[var(--dur-fast)] hover:bg-[var(--color-hover)]",
                              )}
                            >
                              <button
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                title={m.id}
                                onClick={() => {
                                  setModelDraft(m.id);
                                  setCustomModel("");
                                }}
                                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                              >
                                <span
                                  aria-hidden
                                  className={cn(
                                    "grid h-4 w-4 shrink-0 place-items-center rounded-full border transition-colors duration-[var(--dur-fast)]",
                                    selected
                                      ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-base)]"
                                      : "border-[var(--color-line-strong)] text-transparent",
                                  )}
                                >
                                  <Check size={10} strokeWidth={3} />
                                </span>
                                <span
                                  className={cn(
                                    "min-w-0 truncate text-[length:var(--font-size-meta)]",
                                    selected
                                      ? "font-medium text-[var(--color-primary)]"
                                      : "text-[var(--color-secondary)]",
                                  )}
                                >
                                  {m.label}
                                </span>
                                {m.id !== m.label && (
                                  <span className="min-w-0 truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                                    {m.id}
                                  </span>
                                )}
                              </button>
                              {m.hint && (
                                <span className="shrink-0 text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                                  {m.hint}
                                </span>
                              )}
                              {p.id === state.defaultProviderId &&
                              m.id === state.defaultModelId ? (
                                <span className="shrink-0 rounded-[var(--radius-chip)] border border-[var(--color-line-strong)] px-1.5 py-px text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                                  默认
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setAsDefault(p.id, m.id)}
                                  className="shrink-0 rounded-[var(--radius-chip)] px-1.5 py-0.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]"
                                >
                                  设为默认
                                </button>
                              )}
                              {isCustom && (
                                <button
                                  type="button"
                                  aria-label={`从清单移除 ${m.id}`}
                                  title="从我的清单移除"
                                  onClick={() => {
                                    removeCustomModel(preset.id, m.id);
                                    if (modelDraft === m.id)
                                      setModelDraft(preset.models[0]?.id ?? "");
                                  }}
                                  className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-danger)]"
                                >
                                  <X size={11} strokeWidth={1.5} />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="m-0 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
                        该服务商暂无内置模型，可在下方填写自定义模型 ID。
                      </p>
                    )}

                    <div className="mb-1.5 mt-4 flex items-baseline justify-between">
                      <span className="text-[length:var(--font-size-caption)] font-medium text-[var(--color-secondary)]">
                        连接配置
                      </span>
                      <span className="truncate text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                        {preset.label}
                      </span>
                    </div>
                    <div className="flex flex-col gap-3.5 rounded-[var(--radius-block)] border border-[var(--color-line)] bg-[var(--color-base)] p-3.5">
                      <label className="flex flex-col gap-1.5">
                        <span className="flex w-full items-center gap-1.5 text-[length:var(--font-size-meta)]">
                          <Hash size={13} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                          <span className="font-medium text-[var(--color-primary)]">自定义模型 ID</span>
                          <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                            输入后点「添加到清单」，长期保留在上方列表
                          </span>
                        </span>
                        <span className="flex items-center gap-1.5">
                          <input
                            value={customModel}
                            onChange={(e) => setCustomModel(e.target.value)}
                            placeholder={preset.models[0]?.id ?? "如 gpt-5、deepseek-chat…"}
                            aria-label="自定义模型 ID"
                            spellCheck={false}
                            className={`${FIELD_INPUT_CLASS} min-w-0 flex-1 font-code`}
                          />
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="shrink-0"
                            disabled={!customModel.trim()}
                            onClick={() => {
                              const id = customModel.trim();
                              if (!id) return;
                              if (addCustomModel(providerDraft, id)) {
                                toast.success(`已添加到我的模型清单：${id}`);
                              } else {
                                toast.info("该模型已在清单中");
                              }
                              setModelDraft(id);
                              setCustomModel("");
                            }}
                          >
                            添加到清单
                          </Button>
                        </span>
                      </label>
                      <label className="flex flex-col gap-1.5">
                        <span className="flex w-full items-center gap-1.5 text-[length:var(--font-size-meta)]">
                          <Globe size={13} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                          <span className="font-medium text-[var(--color-primary)]">Base URL</span>
                          <span className="ml-auto text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                            留空使用服务商默认地址
                          </span>
                        </span>
                        <input
                          value={baseURLDraft}
                          onChange={(e) => setBaseURLDraft(e.target.value)}
                          placeholder={preset.baseURL}
                          aria-label="Base URL"
                          spellCheck={false}
                          className={`${FIELD_INPUT_CLASS} w-full font-code`}
                        />
                      </label>
                      <label className="flex flex-col gap-1.5">
                        <span className="flex w-full items-center gap-1.5 text-[length:var(--font-size-meta)]">
                          <KeyRound size={13} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
                          <span className="font-medium text-[var(--color-primary)]">API Key</span>
                        </span>
                        <span className="relative">
                          <input
                            type={showKey ? "text" : "password"}
                            value={apiKeyDraft}
                            onChange={(e) => setApiKeyDraft(e.target.value)}
                            placeholder={preset.keyHint}
                            aria-label="API Key"
                            autoComplete="off"
                            className={`${FIELD_INPUT_CLASS} w-full pr-9 font-code`}
                          />
                          <button
                            type="button"
                            aria-label={showKey ? "隐藏密钥" : "显示密钥"}
                            title={showKey ? "隐藏密钥" : "显示密钥"}
                            onClick={() => setShowKey((v) => !v)}
                            className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-[var(--radius-chip)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
                          >
                            {showKey ? (
                              <EyeOff size={14} strokeWidth={1.5} />
                            ) : (
                              <Eye size={14} strokeWidth={1.5} />
                            )}
                          </button>
                        </span>
                        <span className="flex items-start gap-1.5 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
                          <Info size={12} strokeWidth={1.5} className="mt-px shrink-0" aria-hidden />
                          <span>
                            仅存本机浏览器存储、按服务商分开；也可不填，只在服务端环境变量{" "}
                            <span className="font-code text-[var(--color-secondary)]">{preset.keyEnv}</span>{" "}
                            中配置。
                            {preset.keyUrl && (
                              <>
                                {" "}
                                <a
                                  href={preset.keyUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-[var(--color-secondary)] transition-colors hover:text-[var(--color-primary)]"
                                >
                                  <ExternalLink size={11} strokeWidth={1.5} />
                                  获取 Key
                                </a>
                              </>
                            )}
                          </span>
                        </span>
                      </label>
                    </div>

                    <div className="mt-3.5 flex items-center gap-2.5 rounded-[var(--radius-block)] border border-[var(--color-line-strong)] bg-[var(--color-base)] px-3 py-2.5">
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[var(--radius-chip)] bg-[var(--color-hover)]">
                        <Cpu size={14} strokeWidth={1.5} className="text-[var(--color-secondary)]" />
                      </span>
                      <span className="min-w-0 flex-1 leading-relaxed text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
                        将配置为{" "}
                        <span className="font-medium text-[var(--color-primary)]">{preset.label}</span>
                        {" · "}
                        <span className="font-code text-[var(--color-primary)]">
                          {customModel.trim() || modelDraft || "未选择模型"}
                        </span>
                        {apiKeyDraft.trim()
                          ? " · Key 已填写"
                          : preset.id === "ollama"
                            ? ""
                            : " · 未填 Key（用服务端环境变量）"}
                      </span>
                      <Button variant="primary" size="sm" onClick={applyModelConfig} className="shrink-0">
                        <Zap size={13} strokeWidth={1.5} />
                        应用配置
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Section>

      {/* 添加供应商 modal (reference shape) */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="w-[var(--dialog-max)] p-5" aria-describedby={undefined}>
          <DialogTitle className="text-[length:var(--font-size-section)] font-semibold">
            添加供应商
          </DialogTitle>
          <div className="mt-4 flex flex-col gap-4">
            <label className="flex flex-col gap-1.5">
              <span className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]">
                供应商
              </span>
              <UiSelect
                className="h-9 w-full"
                value={
                  allProviders.find((p) => p.id === (addProviderId || preset.id))?.label ??
                  "请选择供应商"
                }
                options={allProviders.map((p) => p.label)}
                ariaLabel="供应商"
                onChange={(label) => {
                  const p = allProviders.find((x) => x.label === label);
                  if (p) setAddProviderId(p.id);
                }}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]">
                API Key
              </span>
              <span className="relative">
                <input
                  type={addShowKey ? "text" : "password"}
                  value={addKey}
                  onChange={(e) => setAddKey(e.target.value)}
                  placeholder="请输入 API Key"
                  aria-label="API Key"
                  autoComplete="off"
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] pl-3 pr-9 font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
                />
                <button
                  type="button"
                  aria-label={addShowKey ? "隐藏密钥" : "显示密钥"}
                  title={addShowKey ? "隐藏密钥" : "显示密钥"}
                  onClick={() => setAddShowKey((v) => !v)}
                  className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-[var(--radius-chip)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
                >
                  {addShowKey ? <EyeOff size={14} strokeWidth={1.5} /> : <Eye size={14} strokeWidth={1.5} />}
                </button>
              </span>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-[length:var(--font-size-meta)] font-medium text-[var(--color-primary)]">
                Base URL
                <span className="ml-2 font-normal text-[var(--color-muted)]">可选，留空使用默认地址</span>
              </span>
              <input
                value={addBaseURL}
                onChange={(e) => setAddBaseURL(e.target.value)}
                placeholder="https://…"
                aria-label="Base URL"
                spellCheck={false}
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-3 font-code text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
              />
            </label>
            <p className="m-0 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
              保存后将在下方展开该供应商的配置区，确认模型后点「应用配置」生效。
            </p>
          </div>
          <div className="mt-5 flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setAddOpen(false)}>
              取消
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={saveAddedProvider}>
              保存
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 审批规则 / 已归档                                                   */
/* ------------------------------------------------------------------ */

function RulesPage({
  rules,
  onRevoke,
}: {
  rules: ApprovalRule[];
  onRevoke: (key: string) => void;
}) {
  const { adapter } = useHarnessActions();
  return (
    <Section
      title="审批规则"
      desc="在会话中选择「始终允许」同类命令后会记住的规则，可在此撤销。"
    >
      {rules.length === 0 ? (
        <Card>
          <Row>
            <RowText
              icon={ShieldCheck}
              label="暂无记忆规则"
              desc="在会话中选择「始终允许」同类命令将记住"
            />
          </Row>
        </Card>
      ) : (
        <Card>
          {rules.map((rule, i) => (
            <Row key={rule.key} divided={i > 0}>
              <RowText
                icon={ShieldCheck}
                label={<span className="font-code">{rule.key}</span>}
                desc={rule.name || rule.family}
              />
              <Button
                variant="danger"
                size="sm"
                className="shrink-0"
                onClick={async () => {
                  try {
                    const ok = await adapter.revokeApprovalRule?.(rule.key);
                    if (ok === true) {
                      onRevoke(rule.key);
                      toast.success("已撤销该规则");
                    } else {
                      toast.error("撤销失败，规则仍在生效");
                    }
                  } catch {
                    toast.error("撤销失败，规则仍在生效");
                  }
                }}
              >
                撤销
              </Button>
            </Row>
          ))}
        </Card>
      )}
    </Section>
  );
}

function ArchivedPage({
  sessions,
  onOpen,
}: {
  sessions: Array<{
    sessionId: string;
    title: string;
    model: string;
    updatedAt: number;
  }>;
  onOpen: (id: string) => void;
}) {
  const { dispatch, adapter } = useHarnessActions();
  return (
    <Section title="已归档会话" desc="归档的会话不在主列表显示，可随时取消归档或直接打开。">
      {sessions.length === 0 ? (
        <Card>
          <Row>
            <RowText icon={Archive} label="暂无归档会话" desc="在会话菜单中归档的会话会出现在这里" />
          </Row>
        </Card>
      ) : (
        <Card>
          {sessions.map((s, i) => (
            <Row key={s.sessionId} divided={i > 0}>
              <RowText
                icon={Archive}
                label={s.title || s.sessionId}
                desc={`${s.model} · ${formatRelative(s.updatedAt, Date.now())}`}
              />
              <span className="flex shrink-0 items-center gap-1.5">
                <Button type="button" variant="secondary" size="sm" onClick={() => onOpen(s.sessionId)}>
                  打开
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    dispatch({
                      type: "ui/archive_session",
                      sessionId: s.sessionId,
                      archived: false,
                    });
                    adapter.archiveSession?.(s.sessionId, false);
                  }}
                >
                  取消归档
                </Button>
              </span>
            </Row>
          ))}
        </Card>
      )}
    </Section>
  );
}
