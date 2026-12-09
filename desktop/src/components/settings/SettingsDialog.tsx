import {
  AlignJustify,
  Database,
  Keyboard,
  SunMoon,
  Terminal,
  Type,
  User,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { getProfileName, setProfileName } from "../../lib/profile";
import { useHarness } from "../../state/store";
import { modLabel } from "../../hooks/useKeyboard";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { Select as UiSelect } from "../ui/select";
import { Segmented } from "../../ui/primitives/Segmented";
import { Logo } from "../../ui/primitives/Logo";

const UI_FONTS = ["Inter", "Noto Sans SC", "Microsoft YaHei", "系统默认"];
const CODE_FONTS = ["JetBrains Mono", "Cascadia Code", "Consolas", "ui-monospace"];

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
  const { state, dispatch, setAdapterKind } = useHarness();
  const [nameDraft, setNameDraft] = useState(getProfileName);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[var(--settings-max)] p-0" aria-describedby={undefined}>
        <DialogTitle className="flex items-center gap-2 border-b border-[var(--color-line)] pb-3 text-[length:var(--font-size-section)]">
          <Logo className="h-5 w-5 text-[var(--color-primary)]" />
          设置
        </DialogTitle>

        {/* No inner scroll trap: the whole dialog fits its content. The
            previous max-h-[menu] box cut the shortcut list off mid-row. */}
        <div className="px-5 pb-5 pt-2">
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

          <Section title="数据">
            <Row icon={Database} label="数据源">
              <Segmented
                ariaLabel="数据源"
                value={state.adapter}
                options={[
                  { value: "mock", label: "演示" },
                  { value: "real", label: "实时" },
                ]}
                onChange={(v) => setAdapterKind(v as "mock" | "real")}
              />
            </Row>
          </Section>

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
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Section({
  title,
  icon: Icon,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-4 border-t border-[var(--color-line)] pt-3 first:mt-1 first:border-t-0 first:pt-1">
      <div className="mb-1 flex items-center gap-1.5 text-[length:var(--font-size-meta)] font-medium text-[var(--color-secondary)]">
        {Icon && <Icon size={13} strokeWidth={1.5} className="shrink-0 text-[var(--color-muted)]" />}
        {title}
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
  label: string;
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
