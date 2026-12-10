import { Logo, type LogoVariant } from "../ui/primitives/Logo";
import "./../styles/globals.css";

/** Logo review page (route /__logo): five mark candidates; E (orbit) is the chosen default. */
const OPTIONS: Array<{ id: LogoVariant; name: string; desc: string }> = [
  { id: "aperture", name: "A · 光圈", desc: "镜头叶片 + 六边形开口，技术感最强" },
  { id: "lens", name: "B · 镜头环", desc: "同心环 + 瞳孔点，极简、识别快" },
  { id: "w", name: "C · W 字标", desc: "Witness 首字母几何字标，品牌感明确" },
  { id: "spark", name: "D · 星芒", desc: "四角星，轻盈现代，AI 产品常见语言" },
  { id: "orbit", name: "E · 轨道（当前默认）", desc: "三段断环环绕中心，有运行/调度动势" },
];

export function LogoOptions() {
  return (
    <div className="min-h-screen bg-[var(--color-base)] px-8 py-10 text-[var(--color-primary)]">
      <div className="mx-auto max-w-4xl">
        <h1 className="m-0 text-[length:var(--font-size-section)] font-semibold">Witness Logo 候选</h1>
        <p className="mt-1 text-[length:var(--font-size-meta)] text-[var(--color-secondary)]">
          每款下方小号为侧栏 20px 实际尺寸。选一个编号告诉我即可全站换上。
        </p>
        <div className="mt-6 grid grid-cols-3 gap-4">
          {OPTIONS.map((o) => (
            <div
              key={o.id}
              className="flex flex-col items-center gap-3 rounded-[var(--radius-card)] border border-[var(--color-line)] bg-[var(--color-elevated)] px-4 py-6 text-center"
            >
              <Logo variant={o.id} className="h-11 w-11 text-[var(--color-primary)]" />
              <Logo variant={o.id} className="h-5 w-5 text-[var(--color-primary)]" />
              <div>
                <div className="text-[length:var(--font-size-body)] font-semibold">{o.name}</div>
                <div className="mt-1 text-[length:var(--font-size-meta)] leading-relaxed text-[var(--color-secondary)]">
                  {o.desc}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
