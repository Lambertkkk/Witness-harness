import {
  AlignJustify,
  Check,
  Cpu,
  ExternalLink,
  Globe,
  Hash,
  Info,
  Keyboard,
  KeyRound,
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
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { getProfileName, setProfileName } from "../../lib/profile";
import {
  getApiKey,
  PROVIDERS_FRONTEND,
  setApiKey,
  type ApprovalRule,
} from "../../lib/models";
import { Button } from "../../ui/primitives/Button";
import { cn } from "../../lib/cn";
import {
  addCustomModel,
  mergeProviderModels,
  removeCustomModel,
  useCustomModels,
} from "../../lib/customModels";
import { markProviderConfigured, useConfiguredProviders } from "../../lib/modelConfig";
import { usePluginProviders } from "../../lib/pluginProviders";

/** Inset fields inside the elevated 连接配置 panel (canvas wells). */
const FIELD_INPUT_CLASS =
  "h-8 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-canvas)] px-2.5 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none";
import { useHarness } from "../../state/store";
import { modLabel } from "../../hooks/useKeyboard";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { Select as UiSelect } from "../ui/select";
import { Segmented } from "../../ui/primitives/Segmented";
import { Logo } from "../../ui/primitives/Logo";

const UI_FONTS = ["Inter", "Noto Sans SC", "Microsoft YaHei", "系统默认"];
const CODE_FONTS = ["JetBrains Mono", "Cascadia Code", "Consolas", "ui-monospace"];

type SettingsCategory = "general" | "model" | "rules" | "shortcuts";

const CATEGORIES: Array<{ id: SettingsCategory; label: string; icon: LucideIcon }> = [
  { id: "general", label: "通用设置", icon: SlidersHorizontal },
  { id: "model", label: "模型服务", icon: Cpu },
  { id: "rules", label: "审批规则", icon: ShieldCheck },
  { id: "shortcuts", label: "快捷键", icon: Keyboard },
];

const SHORTCUTS: Array<{ keys: string; desc: string }> = [
  { keys: `${modLabel}+K`, desc: "命令面板" },
  { keys: "Enter", desc: "发送" },
  { keys: "Shift+Enter", desc: "换行" },
  { keys: "Esc", desc: "中断 / 关闭浮层" },
  { keys: "@", desc: "引用文件" },
  { keys: "/", desc: "命令" },
  { keys: `${modLabel}+\\`, desc: "折叠侧栏" },
];

export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { state, dispatch, adapter } = useHarness();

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
  const [nameDraft, setNameDraft] = useState(getProfileName);

  // One-click model setup drafts (applied together by the 一键配置 button).
  const [providerDraft, setProviderDraft] = useState(state.providerId);
  const pluginProviders = usePluginProviders();
  const allProviders = [
    ...PROVIDERS_FRONTEND,
    ...pluginProviders.filter((pp) => !PROVIDERS_FRONTEND.some((fp) => fp.id === pp.id)),
  ];
  const preset = allProviders.find((p) => p.id === providerDraft) ?? allProviders[0];
  const [modelDraft, setModelDraft] = useState(state.modelId);
  const [customModel, setCustomModel] = useState("");
  const [baseURLDraft, setBaseURLDraft] = useState(state.providerBaseURL);
  const [apiKeyDraft, setApiKeyDraft] = useState(() => getApiKey(state.providerId));
  const customs = useCustomModels();
  const configured = useConfiguredProviders();
  const configuredCount = allProviders.filter(
    (p) => configured.has(p.id) || p.authAvailable === true,
  ).length;
  const providerModels = mergeProviderModels(preset, customs);
  const [cat, setCat] = useState<SettingsCategory>("general");

  // The dialog stays mounted between opens, so re-sync every draft from
  // store/localStorage each time it opens (model picker changes made
  // elsewhere must be reflected here, not stale values from first open).
  useEffect(() => {
    if (!open) return;
    setProviderDraft(state.providerId);
    setModelDraft(state.modelId);
    setBaseURLDraft(state.providerBaseURL);
    setApiKeyDraft(getApiKey(state.providerId));
    setNameDraft(getProfileName());
    setCustomModel("");
    // state is read at open time on purpose; reopening re-runs this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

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
    // Plugin providers have no builtin server preset: persist their declared
    // endpoint as the baseURL fallback so prompts carry it to the server.
    const isPluginProvider = pluginProviders.some((p) => p.id === providerDraft);
    dispatch({
      type: "ui/set_provider_config",
      providerId: providerDraft,
      baseURL: isPluginProvider
        ? baseURLDraft.trim() || preset.baseURL
        : baseURLDraft.trim(),
    });
    dispatch({ type: "ui/set_model", modelId });
    setApiKey(providerDraft, apiKeyDraft.trim());
    markProviderConfigured(providerDraft);
    toast.success("模型已配置，下一轮对话生效");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[var(--dialog-max-height)] w-[var(--settings-max)] flex-col p-0"
        aria-describedby={undefined}
      >
        <DialogTitle className="flex items-center gap-2 border-b border-[var(--color-line)] pb-3 text-[length:var(--font-size-section)]">
          <Logo className="h-5 w-5 text-[var(--color-primary)]" />
          设置
        </DialogTitle>

        {/* Two-pane layout (category rail + content), like mature settings
            surfaces: the rail picks a category, the right pane scrolls. */}
        <div className="flex min-h-0 flex-1">
          <nav
            aria-label="设置分类"
            className="flex w-44 shrink-0 flex-col gap-1 border-r border-[var(--color-line)] p-2.5"
          >
            {CATEGORIES.map(({ id, label, icon: Icon }) => {
              const active = cat === id;
              const badge =
                id === "model" && configuredCount > 0
                  ? configuredCount
                  : id === "rules" && rules.length > 0
                    ? rules.length
                    : undefined;
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => setCat(id)}
                  className={cn(
                    "flex h-9 items-center gap-2.5 rounded-[var(--radius-control)] px-3 text-left text-[length:var(--font-size-body)] transition-colors duration-[var(--dur-fast)]",
                    active
                      ? "bg-[var(--color-hover)] font-medium text-[var(--color-primary)]"
                      : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]",
                  )}
                >
                  <Icon
                    size={16}
                    strokeWidth={1.5}
                    className={active ? "text-[var(--color-primary)]" : "text-[var(--color-muted)]"}
                  />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {badge !== undefined && (
                    <span className="shrink-0 font-code text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
          <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
          {cat === "general" && (
          <>
          <Section title="本地用户">
            <Row icon={User} label="显示名称">
              <input
                value={nameDraft}
                onChange={(e) => {
                  setNameDraft(e.target.value);
                  setProfileName(e.target.value);
                }}
                placeholder="本地用户"
                aria-label="显示名称"
                className="h-7 w-44 rounded-[var(--radius-control)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-2 text-[length:var(--font-size-meta)] text-[var(--color-primary)] placeholder:text-[var(--color-muted)] focus:border-[var(--color-line-strong)] focus:outline-none"
              />
            </Row>
          </Section>

          <Section title="外观">
            <Row icon={SunMoon} label="主题">
              <Segmented
                ariaLabel="外观"
                value={state.theme}
                options={[
                  { value: "dark", label: "深色" },
                  { value: "light", label: "浅色" },
                ]}
                onChange={(v) => dispatch({ type: "ui/set_theme", theme: v as "dark" | "light" })}
              />
            </Row>
            <Row icon={AlignJustify} label="密度">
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
          </Section>

          <Section title="字体">
            <Row icon={Type} label="界面字体">
              <UiSelect
                className="h-7"
                value={state.uiFont}
                options={UI_FONTS}
                ariaLabel="界面字体"
                onChange={(v) => dispatch({ type: "ui/set_fonts", uiFont: v })}
              />
            </Row>
            <Row icon={Terminal} label="代码字体">
              <UiSelect
                className="h-7"
                value={state.codeFont}
                options={CODE_FONTS}
                ariaLabel="代码字体"
                onChange={(v) => dispatch({ type: "ui/set_fonts", codeFont: v })}
              />
            </Row>
          </Section>

          </>
          )}
          {cat === "model" && (
          <>
          <Section
            title="模型服务"
            meta={`${configuredCount}/${allProviders.length} 已配置`}
          >
            {/* Provider cards: one glance shows every option + the active one. */}
            <div
              role="radiogroup"
              aria-label="服务商"
              className="grid grid-cols-3 gap-2"
            >
              {allProviders.map((p) => {
                const selected = p.id === providerDraft;
                const isConfigured = configured.has(p.id) || p.authAvailable === true;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={`${p.label} · ${p.keyEnv}`}
                    onClick={() => changeProvider(p.id)}
                    className={cn(
                      "flex flex-col items-start gap-1 rounded-[var(--radius-card)] border px-3 py-2.5 text-left transition-colors duration-[var(--dur-fast)]",
                      selected
                        ? "border-[var(--color-line-strong)] bg-[var(--color-hover)]"
                        : "border-[var(--color-line)] bg-[var(--color-elevated)] hover:border-[var(--color-line-strong)]",
                    )}
                  >
                    <span className="flex w-full items-center gap-1.5 text-[length:var(--font-size-body)] font-medium text-[var(--color-primary)]">
                      <span className="min-w-0 flex-1 truncate">{p.label}</span>
                      {selected && (
                        <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[var(--color-accent)] text-[var(--color-base)]">
                          <Check size={10} strokeWidth={3} />
                        </span>
                      )}
                    </span>
                    <span className="w-full truncate font-code text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                      {p.keyEnv}
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] border px-1.5 py-px text-[length:var(--font-size-caption)]",
                        isConfigured
                          ? "border-[var(--color-line)] text-[var(--color-secondary)]"
                          : "border-[var(--color-line)] text-[var(--color-muted)]",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "h-1.5 w-1.5 rounded-full",
                          isConfigured ? "bg-[var(--color-success)]" : "bg-[var(--color-muted)]",
                        )}
                      />
                      {isConfigured ? "已配置" : "未配置"}
                    </span>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section
            title="当前模型"
            meta={providerModels.length > 0 ? `${providerModels.length} 个可用` : undefined}
          >

            {/* Model chips: presets first, then the user's own additions
                (removable). The list is the user's — not mock data. */}
            {providerModels.length > 0 ? (
              <div
                className="flex max-h-44 flex-wrap content-start items-center gap-1.5 overflow-y-auto rounded-[var(--radius-card)] border border-[var(--color-line)] bg-[var(--color-elevated)] p-2.5 pr-1.5"
                role="radiogroup"
                aria-label="模型"
              >
                {providerModels.map((m) => {
                  const selected = m.id === modelDraft && !customModel.trim();
                  const isCustom = !preset.models.some((p) => p.id === m.id);
                  return (
                    <span
                      key={m.id}
                      className={cn(
                        "flex h-7 items-center gap-0.5 rounded-[var(--radius-pill)] border pl-2.5 pr-1 transition-colors duration-[var(--dur-fast)]",
                        selected
                          ? "border-[var(--color-accent)] bg-[var(--color-accent)] font-medium text-[var(--color-base)]"
                          : "border-[var(--color-line)] bg-[var(--color-canvas)] text-[var(--color-secondary)] hover:border-[var(--color-line-strong)] hover:text-[var(--color-primary)]",
                      )}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => {
                          setModelDraft(m.id);
                          setCustomModel("");
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <span className="font-code text-[length:var(--font-size-meta)]">{m.label}</span>
                        {m.hint && (
                          <span
                            className={cn(
                              "text-[length:var(--font-size-caption)]",
                              selected ? "text-[var(--color-base)] opacity-70" : "text-[var(--color-muted)]",
                            )}
                          >
                            {m.hint}
                          </span>
                        )}
                      </button>
                      {isCustom && (
                        <button
                          type="button"
                          aria-label={`从清单移除 ${m.id}`}
                          title="从我的清单移除"
                          onClick={() => {
                            removeCustomModel(preset.id, m.id);
                            if (modelDraft === m.id) setModelDraft(preset.models[0]?.id ?? "");
                          }}
                          className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-[var(--color-muted)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-danger)]"
                        >
                          <X size={11} strokeWidth={1.5} />
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="m-0 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
                该服务商暂无内置模型，可在下方填写自定义模型 ID。
              </p>
            )}
          </Section>

          <Section title="连接配置" meta={preset.label}>
            {/* Full-width fields: custom model / endpoint / key, grouped
                in one panel with inset wells. */}
            <div className="flex flex-col gap-3.5 rounded-[var(--radius-card)] border border-[var(--color-line)] bg-[var(--color-elevated)] p-3.5">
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
                <span className="flex items-center gap-1.5">
                  <input
                    type="password"
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder={preset.keyHint}
                    aria-label="API Key"
                    autoComplete="off"
                    className={`${FIELD_INPUT_CLASS} min-w-0 flex-1 font-code`}
                  />
                  {preset.keyUrl && (
                    <a
                      href={preset.keyUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="flex shrink-0 items-center gap-1 text-[length:var(--font-size-meta)] text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
                    >
                      <ExternalLink size={12} strokeWidth={1.5} />
                      获取 Key
                    </a>
                  )}
                </span>
                <span className="flex items-start gap-1.5 text-[length:var(--font-size-caption)] leading-relaxed text-[var(--color-muted)]">
                  <Info size={12} strokeWidth={1.5} className="mt-px shrink-0" aria-hidden />
                  <span>
                    仅存本机浏览器存储、按服务商分开；也可不填，只在服务端环境变量{" "}
                    <span className="font-code text-[var(--color-secondary)]">{preset.keyEnv}</span>{" "}
                    中配置。
                  </span>
                </span>
              </label>
            </div>

            {/* Effective-config summary + apply, one line. */}
            <div className="mt-3.5 flex items-center gap-2.5 rounded-[var(--radius-card)] border border-[var(--color-line-strong)] bg-[var(--color-elevated)] px-3 py-2.5">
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
                {apiKeyDraft.trim() ? " · Key 已填写" : preset.id === "ollama" ? "" : " · 未填 Key（用服务端环境变量）"}
              </span>
              <Button variant="primary" size="sm" onClick={applyModelConfig} className="shrink-0">
                <Zap size={13} strokeWidth={1.5} />
                应用配置
              </Button>
            </div>
          </Section>

          </>
          )}
          {cat === "rules" && (
          <>
          <Section title="审批规则" icon={ShieldCheck}>
            {rules.length === 0 ? (
              <div className="py-1 text-[length:var(--font-size-meta)] text-[var(--color-muted)]">
                暂无记忆规则（在会话中选择「始终允许」同类命令将记住）
              </div>
            ) : (
              rules.map((rule) => (
                <Row
                  key={rule.key}
                  icon={ShieldCheck}
                  label={<span className="font-code">{rule.key}</span>}
                >
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={async () => {
                      await adapter.revokeApprovalRule?.(rule.key);
                      setRules((rs) => rs.filter((r) => r.key !== rule.key));
                    }}
                  >
                    撤销
                  </Button>
                </Row>
              ))
            )}
          </Section>

          </>
          )}
          {cat === "shortcuts" && (
          <Section title="快捷键" icon={Keyboard}>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 pt-1">
              {SHORTCUTS.map((s) => (
                <div key={s.keys} className="flex items-center justify-between">
                  <span className="text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
                    {s.desc}
                  </span>
                  <kbd className="rounded-[var(--radius-tiny)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-1.5 py-0.5 font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]">
                    {s.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </Section>
          )}
          </div>
        </div>

        {/* Explicit close path: the corner X can sit under the Windows
            title-bar overlay when the window is narrow, and an explicit
            button must always be reachable. Esc also closes (Radix). */}
        <div className="flex items-center gap-2 border-t border-[var(--color-line)] px-5 py-3">
          <span className="flex items-center gap-1.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
            <kbd className="rounded-[var(--radius-tiny)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-1.5 py-0.5 font-code text-[length:var(--font-size-caption)] text-[var(--color-secondary)]">
              Esc
            </kbd>
            或点击外部区域关闭
          </span>
          <Button
            variant="secondary"
            size="sm"
            className="ml-auto"
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Section({
  title,
  icon: Icon,
  meta,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  /** Right-aligned summary (counts, current value) on the heading line. */
  meta?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-5 border-t border-[var(--color-line)] pt-4 first:mt-0 first:border-t-0 first:pt-0">
      <div className="mb-2.5 flex items-baseline gap-2">
        {Icon && (
          <Icon size={14} strokeWidth={1.5} className="relative top-px shrink-0 text-[var(--color-muted)]" />
        )}
        <h3 className="m-0 text-[length:var(--font-size-body)] font-semibold text-[var(--color-primary)]">
          {title}
        </h3>
        {meta && (
          <span className="ml-auto truncate text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
            {meta}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

function Row({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between py-2">
      <span className="flex items-center gap-2.5 text-[length:var(--font-size-body)] text-[var(--color-primary)]">
        <Icon size={16} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />
        {label}
      </span>
      {children}
    </div>
  );
}
