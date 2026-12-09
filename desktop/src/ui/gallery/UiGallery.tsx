import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronRight, Component, Copy, FileText, Layers, Palette, Ruler, Sliders, Square } from "lucide-react";
import { cn } from "../../lib/cn";
import {
  Block,
  Button,
  Chip,
  CountChip,
  Divider,
  Gutter,
  Icon,
  IconButton,
  Progress,
  ProgressRing,
  ScrollArea,
  Segmented,
  StatusDot,
  Surface,
  SurfaceBody,
  SurfaceFoot,
  SurfaceHead,
  Text,
} from "../index";
import {
  densities,
  fontSize,
  layout,
  radius,
  rhythm,
  space,
  themes,
  type ThemeName,
} from "../tokens";
import {
  ActionCluster,
  DiffStat,
  FilterRow,
  FileChip,
  InlineCode,
  KeyValue,
  ListGroup,
  ListRow,
  Panel,
  PanelBody,
  PanelFooter,
  PanelHeader,
  PanelSection,
  SectionLabel,
  Skeleton,
  Stat,
  TabStrip,
} from "../composites";

/**
 * /__ui — the development visual baseline (v4 §4).
 *
 * Not a product page and deliberately not in the navigation: it is the page
 * every visual decision is checked against before it reaches a feature. If a
 * component looks wrong here, no amount of real content will save it.
 *
 * It runs inside the same three-column constitution the product uses, because
 * a design system proved only on a plain white page is not proved at all.
 */

type SectionId = "surface" | "type" | "controls" | "feedback" | "composites" | "layout";

const SECTIONS: { id: SectionId; label: string; icon: typeof Palette }[] = [
  { id: "surface", label: "Surface", icon: Square },
  { id: "type", label: "Type", icon: Layers },
  { id: "controls", label: "Controls", icon: Sliders },
  { id: "feedback", label: "Feedback", icon: Palette },
  { id: "composites", label: "Composites", icon: Component },
  { id: "layout", label: "Layout", icon: Ruler },
];

/**
 * Relative luminance of a #rrggbb token, for the acceptance ladder.
 *
 * Rec.601 weights — the same formula `tokens.test.ts` asserts with, so the
 * numbers on screen and the numbers in CI are the same numbers.
 */
function luma(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Structural surfaces, in the order the eye reads them left→right. */
const SURFACE_KEYS = ["base", "sidebar", "canvas", "dock", "elevated", "composer"] as const;
/** Interaction states — they sit ON a surface, so they are not ladder steps. */
const STATE_KEYS = ["hover", "active"] as const;

function Section({ id, title, children }: { id: SectionId; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="flex flex-col gap-3 scroll-mt-4">
      <h2 className="m-0 text-[length:var(--font-size-group)] font-[weight:var(--font-weight-medium)] uppercase tracking-[var(--group-title-letter-spacing)] text-[var(--color-muted)]">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function UiGallery() {
  const [theme, setTheme] = useState<ThemeName>("dark");
  const [density, setDensity] = useState<"comfortable" | "compact">("comfortable");
  const [tab, setTab] = useState("changes");
  const [filter, setFilter] = useState<string | null>("all");
  const [active, setActive] = useState<SectionId>("surface");
  const [segment, setSegment] = useState<"local" | "cloud">("local");
  const bodyRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<string | null>(null);

  // The gallery owns the document attributes it previews.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.density = density;
    return () => {
      delete document.documentElement.dataset.theme;
      delete document.documentElement.dataset.density;
    };
  }, [theme, density]);

  const goto = (id: SectionId) => {
    setActive(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value);
    setCopied(value);
    window.setTimeout(() => setCopied((c) => (c === value ? null : c)), 1200);
  };

  const cells = SURFACE_KEYS.map((k) => [k, themes[theme].surfaces[k]] as const);
  // Perceptual order: light inverts the rails, so sorting by luminance is the
  // only order that means "one step" in both themes.
  const ladder = [...cells].sort((a, b) => luma(a[1]) - luma(b[1]));
  const states = STATE_KEYS.map((k) => [k, themes[theme].surfaces[k]] as const);

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--color-base)] text-[var(--color-primary)]">
      {/* ---------------------------------------------------------------- left */}
      <Surface surface="sidebar" width="var(--sidebar-width)">
        <SurfaceHead className="px-3">
          <Text size="meta" weight="semibold" tone="primary" className="tracking-[0.02em]">
            Witness UI
          </Text>
          <span className="ml-auto">
            <Chip tone="neutral">v4</Chip>
          </span>
        </SurfaceHead>

        <SurfaceBody className="p-2">
          <nav className="flex flex-col gap-0.5">
            {SECTIONS.map(({ id, label, icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => goto(id)}
                className={cn(
                  "focus-ring flex h-[var(--sidebar-item-height)] items-center gap-2 rounded-[var(--sidebar-item-radius)]",
                  "px-[var(--sidebar-item-pad-x)] text-left text-[length:var(--font-size-meta)] transition-colors duration-[var(--dur-fast)]",
                  active === id
                    ? "bg-[var(--color-hover)] text-[var(--color-primary)]"
                    : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-primary)]",
                )}
              >
                <Icon icon={icon} size="sm" />
                {label}
              </button>
            ))}
          </nav>
        </SurfaceBody>

        <SurfaceFoot className="px-2">
          <Segmented
            ariaLabel="主题"
            value={theme}
            onChange={setTheme}
            fill
            options={[
              { value: "dark", label: "Dark" },
              { value: "light", label: "Light" },
            ]}
          />
        </SurfaceFoot>
      </Surface>

      <Gutter />

      {/* -------------------------------------------------------------- centre */}
      <Surface surface="canvas">
        <SurfaceHead className="px-4">
          <Text size="body" weight="medium" tone="primary">
            UI Kit
          </Text>
          <span className="mx-3 h-4 w-px bg-[var(--color-line)]" />
          <Text size="meta" tone="muted">
            {SECTIONS.find((s) => s.id === active)?.label}
          </Text>
          <span className="ml-auto flex items-center gap-2">
            <StatusDot status="completed" />
            <Text size="meta" tone="muted" numeric>
              {ladder.length} surfaces
            </Text>
          </span>
        </SurfaceHead>

        <ScrollArea innerRef={bodyRef} fade="bottom" className="px-6 py-5">
          <div className="mx-auto flex w-full max-w-[var(--transcript-max)] flex-col gap-6">
            {/* ------------------------------------------------------ surface */}
            <Section id="surface" title="Surface">
              <Block pad={false}>
                <div className="grid grid-cols-3 gap-px bg-[var(--color-line)]">
                  {cells.map(([name, hex]) => (
                    <div key={name} className="flex flex-col bg-[var(--color-canvas)] p-3">
                      <span
                        className="mb-2 block h-12 w-full rounded-[var(--radius-control)] border border-[var(--color-line)]"
                        style={{ background: hex }}
                      />
                      <Text size="meta" tone="primary" weight="medium">
                        {name}
                      </Text>
                      <button
                        type="button"
                        onClick={() => copy(hex)}
                        className="focus-ring group mt-0.5 flex items-center gap-1 rounded-[var(--radius-tiny)] text-left text-[length:var(--font-size-caption)] text-[var(--color-muted)] transition-colors duration-[var(--dur-fast)] hover:text-[var(--color-secondary)]"
                      >
                        <span className="tabular-nums">{hex}</span>
                        <Icon
                          icon={copied === hex ? Check : Copy}
                          size="sm"
                          className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                        />
                      </button>
                      <Text size="caption" tone="muted" numeric className="mt-0.5">
                        L {luma(hex).toFixed(1)}
                      </Text>
                    </div>
                  ))}
                </div>
              </Block>

              <div className="grid grid-cols-2 gap-3">
                <Block>
                  <Text as="p" size="meta" tone="primary" weight="medium">
                    Block · default
                  </Text>
                  <Text as="p" size="meta" tone="muted" className="mt-1">
                    elevated · 1px line · inner highlight
                  </Text>
                </Block>
                <Block tone="quiet">
                  <Text as="p" size="meta" tone="primary" weight="medium">
                    Block · quiet
                  </Text>
                  <Text as="p" size="meta" tone="muted" className="mt-1">
                    border only, stays on the column surface
                  </Text>
                </Block>
              </div>

              <Block pad={false}>
                <div className="flex items-center gap-3 px-4 py-3">
                  <Text size="caption" tone="muted" className="w-20 shrink-0">
                    interaction
                  </Text>
                  {states.map(([name, hex]) => (
                    <span key={name} className="flex items-center gap-2">
                      <span
                        className="h-4 w-4 rounded-[var(--radius-tiny)] border border-[var(--color-line)]"
                        style={{ background: hex }}
                      />
                      <Text size="caption" tone="secondary">
                        {name}
                      </Text>
                      <Text size="caption" tone="muted" numeric>
                        {hex}
                      </Text>
                    </span>
                  ))}
                  <Text size="caption" tone="muted" className="ml-auto shrink-0">
                    not a ladder step
                  </Text>
                </div>
              </Block>
            </Section>

            {/* ---------------------------------------------------------- type */}
            <Section id="type" title="Type">
              <Block pad={false}>
                <div className="divide-y divide-[var(--color-line)]">
                  {(
                    [
                      ["welcome", "欢迎使用 Witness"],
                      ["section", "会话标题与分区标题"],
                      ["body", "正文 13px —— 对话、说明与绝大多数界面文字"],
                      ["meta", "元信息 12px —— 时间、路径、工具名"],
                      ["group", "分组 11px —— 侧栏分组标题"],
                      ["caption", "注释 10px —— 快捷键、计数、次要标签"],
                    ] as const
                  ).map(([step, sample]) => (
                    <div key={step} className="flex items-baseline gap-4 px-4 py-2.5">
                      <span className="w-28 shrink-0 whitespace-nowrap text-[length:var(--font-size-caption)] tabular-nums text-[var(--color-muted)]">
                        {step} {fontSize[step]}
                      </span>
                      <Text
                        size={step}
                        tone={step === "caption" || step === "group" ? "muted" : "primary"}
                        className="truncate"
                      >
                        {sample}
                      </Text>
                    </div>
                  ))}
                </div>
              </Block>

              <div className="grid grid-cols-3 gap-3">
                {(["regular", "medium", "semibold"] as const).map((w) => (
                  <Block key={w} className="text-center">
                    <Text size="body" tone="primary" weight={w}>
                      字重 {w}
                    </Text>
                    <Text size="caption" tone="muted" className="mt-1 block">
                      {w === "regular" ? "400" : w === "medium" ? "500" : "600"}
                    </Text>
                  </Block>
                ))}
              </div>
            </Section>

            {/* ------------------------------------------------------- controls */}
            <Section id="controls" title="Controls">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" size="md">
                  主操作
                </Button>
                <Button variant="secondary" size="md">
                  次操作
                </Button>
                <Button variant="subtle" size="md">
                  Subtle
                </Button>
                <Button variant="outline" size="md">
                  Outline
                </Button>
                <Button variant="ghost" size="md">
                  Ghost
                </Button>
                <Button variant="danger" size="md">
                  删除
                </Button>
                <Button variant="primary" size="md" disabled>
                  Disabled
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" size="xs">
                  xs
                </Button>
                <Button variant="secondary" size="sm">
                  sm
                </Button>
                <Button variant="secondary" size="md">
                  md
                </Button>
                <Button variant="secondary" size="lg">
                  lg
                </Button>
                <Divider orientation="vertical" className="mx-1" />
                <IconButton label="复制" icon={Copy} />
                <IconButton label="复制到剪贴板" icon={Copy} variant="outline" />
                <IconButton label="已选中" icon={Check} variant="solid" active />
                <IconButton label="禁用" icon={Square} disabled />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Segmented
                  ariaLabel="运行位置"
                  value={segment}
                  onChange={setSegment}
                  options={[
                    { value: "local", label: "本地" },
                    { value: "cloud", label: "云端" },
                  ]}
                />
                <Chip>src/auth/token-store.ts</Chip>
                <Chip tone="accent">deepseek-v4-flash</Chip>
                <Chip tone="success" icon={Check}>
                  已通过
                </Chip>
                <Chip tone="warning">需批准</Chip>
                <Chip tone="danger">失败</Chip>
                <CountChip value={3} />
                <CountChip value={128} tone="accent" />
              </div>
            </Section>

            {/* ------------------------------------------------------- feedback */}
            <Section id="feedback" title="Feedback">
              <Block pad={false}>
                <div className="flex flex-col divide-y divide-[var(--color-line)]">
                  {(
                    [
                      ["running", "运行中"],
                      ["approval", "等待批准"],
                      ["completed", "已完成"],
                      ["failed", "失败"],
                      ["archived", "已归档"],
                    ] as const
                  ).map(([state, label]) => (
                    <div key={state} className="flex items-center gap-3 px-4 py-2.5">
                      <StatusDot state={state} size={8} pulse={false} />
                      <Text size="meta" tone="primary" className="w-20">
                        {label}
                      </Text>
                      <Text size="caption" tone="muted" className="font-code">
                        --dot-{state}
                      </Text>
                      <span className="ml-auto flex items-center gap-2">
                        <span
                          className="h-3 w-3 rounded-[var(--radius-tiny)]"
                          style={{ background: `var(--dot-${state})` }}
                        />
                        <Text size="caption" tone="muted" numeric>
                          {themes[theme].status[state] ?? ""}
                        </Text>
                      </span>
                    </div>
                  ))}
                </div>
              </Block>

              <div className="grid grid-cols-2 gap-3">
                <Block>
                  <div className="flex items-center justify-between">
                    <Text size="meta" tone="secondary">
                      Token 用量
                    </Text>
                    <Text size="meta" tone="primary" numeric weight="medium">
                      62%
                    </Text>
                  </div>
                  <Progress value={62} label="Token 用量" className="mt-2" />
                  <div className="mt-3 flex items-center gap-2">
                    <ProgressRing value={34} label="上下文占用" size={20}>
                      <Text size="caption" tone="muted" numeric>
                        34
                      </Text>
                    </ProgressRing>
                    <Text size="caption" tone="muted">
                      上下文占用
                    </Text>
                  </div>
                </Block>
                <Block tone="quiet">
                  <div className="flex items-center gap-2">
                    <ProgressRing value={100} label="全部完成" size={20} tone="success" />
                    <Text size="meta" tone="secondary">
                      成功 / 警告 / 危险
                    </Text>
                  </div>
                  <div className="mt-3 flex flex-col gap-2">
                    <Progress value={80} tone="success" label="成功" />
                    <Progress value={55} tone="warning" label="警告" />
                    <Progress value={20} tone="danger" label="危险" />
                  </div>
                </Block>
              </div>
            </Section>

            {/* --------------------------------------------------------- layout */}
            <Section id="composites" title="Composites">
              <Text size="caption" tone="muted">
                L2 — business shapes built only from the primitives above.
              </Text>

              <Block>
                <Text as="p" size="meta" tone="primary" weight="medium">
                  Panel
                </Text>
                <div className="mt-3 flex flex-col gap-3">
                  <Panel>
                    <PanelHeader
                      icon={Check}
                      title="需要确认"
                      meta="bash"
                      trailing={<Chip tone="danger">危险</Chip>}
                    />
                    <PanelBody>
                      <Text as="p" size="meta" tone="secondary">
                        rm -rf dist &amp;&amp; pnpm build
                      </Text>
                    </PanelBody>
                    <PanelFooter>
                      <Button size="sm" variant="primary">
                        允许一次
                      </Button>
                      <Button size="sm" variant="secondary">
                        拒绝
                      </Button>
                      <Button size="sm" variant="ghost">
                        本会话始终允许
                      </Button>
                    </PanelFooter>
                  </Panel>

                  <Panel>
                    <PanelHeader
                      interactive
                      title="read_file"
                      titleVariant="code"
                      meta="src/auth/token-store.ts"
                      aria-expanded={false}
                      leading={
                        <ChevronRight
                          aria-hidden
                          strokeWidth={1.5}
                          className="size-4 shrink-0 text-[var(--color-muted)]"
                        />
                      }
                    />
                    <PanelSection label="输出">
                      <Text as="p" size="meta" tone="muted">
                        读取 214 行
                      </Text>
                    </PanelSection>
                  </Panel>

                  <Panel tone="danger">
                    <PanelHeader tone="danger" icon={AlertTriangle} title="找不到入口文件" />
                    <PanelBody>
                      <Text as="p" size="meta" tone="secondary">
                        检查 package.json 的 main 字段。
                      </Text>
                    </PanelBody>
                  </Panel>
                </div>
              </Block>

              <Block>
                <Text as="p" size="meta" tone="primary" weight="medium">
                  ListRow
                </Text>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <ListGroup label="WITNESS-HARNESS" count={3}>
                      <ListRow dot="running" title="重构 auth-middleware" trailing={<Text size="caption" tone="muted" numeric>0:01</Text>} />
                      <ListRow dot="completed" title="给 terminal 面板加 PTY 后端" />
                      <ListRow dot="approval" title="修复 CI 里 flaky 的 upload 测试" selected />
                    </ListGroup>
                  </div>
                  <div>
                    <SectionLabel>File</SectionLabel>
                    <div className="mt-1.5 flex flex-col gap-0.5">
                      <ListRow icon={FileText} title="token-store.ts" subtitle="src/auth" trailing={<DiffStat add={11} del={5} />} />
                      <ListRow icon={FileText} title="middleware.ts" subtitle="src/auth" trailing={<DiffStat add={9} del={4} />} />
                      <ListRow icon={FileText} title="upload.test.ts" subtitle="tests" trailing={<DiffStat add={10} del={0} />} />
                    </div>
                  </div>
                </div>
              </Block>

              <div className="grid grid-cols-2 gap-3">
                <Block>
                  <Text as="p" size="meta" tone="primary" weight="medium">
                    TabStrip
                  </Text>
                  <div className="mt-3 border-b border-[var(--color-line)] pb-2">
                    <TabStrip
                      tabs={[
                        { id: "changes", label: "Changes", count: 3 },
                        { id: "files", label: "Files" },
                        { id: "terminal", label: "Terminal" },
                        { id: "preview", label: "Preview" },
                      ]}
                      value={tab}
                      onChange={setTab}
                      ariaLabel="工作面板"
                    />
                  </div>
                  <div className="mt-3">
                    <FilterRow
                      ariaLabel="状态筛选"
                      value={filter}
                      onChange={setFilter}
                      options={[
                        { value: "all", label: "全部", count: 6 },
                        { value: "running", label: "运行中", count: 2 },
                        { value: "approval", label: "等待批准", count: 1 },
                      ]}
                    />
                  </div>
                </Block>

                <Block>
                  <Text as="p" size="meta" tone="primary" weight="medium">
                    Stat &amp; chips
                  </Text>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Stat value="+30" label="新增" tone="add" />
                    <Stat value="−9" label="删除" tone="del" />
                    <Stat value="62%" label="上下文" tone="accent" />
                    <KeyValue label="耗时" value="1.2s" />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <FileChip path="src/auth/token-store.ts" status="modified" />
                    <InlineCode>pnpm check:ui</InlineCode>
                  </div>
                </Block>
              </div>

              <Block>
                <Text as="p" size="meta" tone="primary" weight="medium">
                  Skeleton
                </Text>
                <div className="mt-3 flex items-center gap-4">
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton className="h-3 w-full" />
                    <Skeleton className="h-3 w-2/3" />
                  </div>
                  <ActionCluster
                    actions={[
                      { id: "copy", label: "复制", icon: Copy },
                      { id: "wrap", label: "换行", icon: Layers },
                    ]}
                  />
                </div>
              </Block>
            </Section>

            <Section id="layout" title="Layout">
              <Block>
                <Text as="p" size="meta" tone="primary" weight="medium">
                  Radius
                </Text>
                <div className="mt-3 grid grid-cols-5 gap-6">
                  {(
                    [
                      ["tiny", layout.radiusTiny],
                      ["chip", radius.chip],
                      ["control", radius.control],
                      ["block", radius.block],
                      ["composer", radius.composer],
                    ] as const
                  ).map(([name, value]) => (
                    <div key={name} className="flex min-w-0 flex-col items-center gap-2">
                      <span
                        className="h-12 w-full border border-[var(--color-line-strong)] bg-[var(--color-hover)]"
                        style={{ borderRadius: value }}
                      />
                      <Text size="caption" tone="muted" truncate>
                        {name}
                      </Text>
                    </div>
                  ))}
                </div>
              </Block>

              <div className="grid grid-cols-2 gap-3">
                <Block>
                  <Text as="p" size="meta" tone="primary" weight="medium">
                    Spacing
                  </Text>
                  <div className="mt-3 flex flex-col gap-2">
                    {Object.entries(space).map(([step, value]) => (
                      <div key={step} className="flex items-center gap-2">
                        <span
                          className="block h-2 rounded-[var(--radius-tiny)] bg-[var(--color-accent)]"
                          style={{ width: value }}
                        />
                        <Text size="caption" tone="muted" numeric>
                          {value}
                        </Text>
                      </div>
                    ))}
                  </div>
                </Block>

                <Block>
                  <div className="flex items-center justify-between">
                    <Text size="meta" tone="primary" weight="medium">
                      Rhythm
                    </Text>
                    <Text size="caption" tone="muted">
                      block {rhythm.block} · tight {rhythm.tight}
                    </Text>
                  </div>
                  <div className="mt-3 flex flex-col gap-[var(--gap-block)]">
                    <div className="flex flex-col gap-[var(--gap-tight)]">
                      <span className="h-2 w-1/3 rounded-[var(--radius-tiny)] bg-[var(--color-line-strong)]" />
                      <span className="h-2 w-2/3 rounded-[var(--radius-tiny)] bg-[var(--color-line)]" />
                    </div>
                    <div className="flex flex-col gap-[var(--gap-tight)]">
                      <span className="h-2 w-1/2 rounded-[var(--radius-tiny)] bg-[var(--color-line-strong)]" />
                      <span className="h-2 w-3/4 rounded-[var(--radius-tiny)] bg-[var(--color-line)]" />
                    </div>
                  </div>
                </Block>
              </div>

              <Block tone="quiet" className="flex items-center gap-3">
                <Text size="meta" tone="secondary">
                  Scroll
                </Text>
                <div className="h-16 flex-1 overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-line)] px-3 py-2">
                  {Array.from({ length: 24 }, (_, i) => (
                    <div key={i} className="py-0.5 text-[length:var(--font-size-caption)] text-[var(--color-muted)]">
                      行 {i + 1}
                    </div>
                  ))}
                </div>
              </Block>
            </Section>
          </div>
        </ScrollArea>
      </Surface>

      <Gutter />

      {/* --------------------------------------------------------------- right */}
      <Surface surface="dock" width="var(--dock-width)">
        <SurfaceHead className="px-3">
          <Text size="meta" weight="medium" tone="primary">
            Tokens
          </Text>
          <span className="ml-auto">
            <Chip tone="neutral">{theme}</Chip>
          </span>
        </SurfaceHead>

        <ScrollArea fade="both" className="px-3 py-3">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Text size="group" tone="muted" weight="medium" className="uppercase tracking-[var(--group-title-letter-spacing)]">
                Ladder
              </Text>
              <div className="flex flex-col gap-1">
                {ladder.map(([name, hex], i) => {
                  const prev = i > 0 ? luma(ladder[i - 1][1]) : null;
                  const delta = prev === null ? null : luma(hex) - prev;
                  return (
                    <div key={name} className="flex items-center gap-2">
                      <span
                        className="h-5 w-5 shrink-0 rounded-[var(--radius-tiny)] border border-[var(--color-line)]"
                        style={{ background: hex }}
                      />
                      <Text size="caption" tone="secondary" className="flex-1">
                        {name}
                      </Text>
                      <Text size="caption" tone="muted" numeric>
                        {luma(hex).toFixed(1)}
                      </Text>
                      <Text size="caption" tone="muted" numeric className="w-9 text-right">
                        {delta === null
                          ? "—"
                          : Math.abs(delta) < 1
                            ? "="
                            : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}`}
                      </Text>
                    </div>
                  );
                })}
              </div>
            </div>

            <Divider />

            <div className="flex flex-col gap-1">
              <Text size="group" tone="muted" weight="medium" className="uppercase tracking-[var(--group-title-letter-spacing)]">
                States
              </Text>
              {states.map(([name, hex]) => (
                <div key={name} className="flex items-center gap-2">
                  <span
                    className="h-5 w-5 shrink-0 rounded-[var(--radius-tiny)] border border-[var(--color-line)]"
                    style={{ background: hex }}
                  />
                  <Text size="caption" tone="secondary" className="flex-1">
                    {name}
                  </Text>
                  <Text size="caption" tone="muted" numeric>
                    {luma(hex).toFixed(1)}
                  </Text>
                </div>
              ))}
            </div>

            <Divider />

            <div className="flex flex-col gap-2">
              <Text size="group" tone="muted" weight="medium" className="uppercase tracking-[var(--group-title-letter-spacing)]">
                Text
              </Text>
              {Object.entries(themes[theme].text).map(([name, value]) => (
                <div key={name} className="flex items-center gap-2">
                  <span
                    className="h-4 w-4 shrink-0 rounded-[var(--radius-tiny)] border border-[var(--color-line)]"
                    style={{ background: value }}
                  />
                  <Text size="caption" tone="secondary" className="flex-1">
                    {name}
                  </Text>
                  <Text size="caption" tone="muted" className="font-code">
                    {value}
                  </Text>
                </div>
              ))}
            </div>

            <Divider />

            <div className="flex flex-col gap-2">
              <Text size="group" tone="muted" weight="medium" className="uppercase tracking-[var(--group-title-letter-spacing)]">
                Accent & semantics
              </Text>
              {Object.entries(themes[theme].semantics)
                .filter(([name]) => !name.endsWith("Soft"))
                .map(([name, value]) => (
                  <div key={name} className="flex items-center gap-2">
                    <span
                      className="h-4 w-4 shrink-0 rounded-[var(--radius-tiny)] border border-[var(--color-line)]"
                      style={{ background: value }}
                    />
                    <Text size="caption" tone="secondary" className="flex-1">
                      {name}
                    </Text>
                    <Text size="caption" tone="muted" className="font-code">
                      {value}
                    </Text>
                  </div>
                ))}
            </div>

            <Divider />

            <div className="flex flex-col gap-2">
              <Text size="group" tone="muted" weight="medium" className="uppercase tracking-[var(--group-title-letter-spacing)]">
                Density
              </Text>
              {Object.entries(densities).map(([name, d]) => {
                const selected = name === density;
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setDensity(name as "comfortable" | "compact")}
                    className={cn(
                      "focus-ring flex items-center gap-2 rounded-[var(--radius-control)] px-1.5 py-1 text-left transition-colors duration-[var(--dur-fast)]",
                      selected ? "bg-[var(--color-hover)]" : "hover:bg-[var(--color-hover)]",
                    )}
                  >
                    <Text
                      size="caption"
                      tone={selected ? "primary" : "muted"}
                      weight={selected ? "medium" : "regular"}
                      className="w-24"
                    >
                      {name}
                    </Text>
                    <Text size="caption" tone="muted" numeric className="font-code min-w-0 flex-1 truncate">
                      head {d.colHead} · item {d.sidebarItem}
                    </Text>
                    {selected && <Icon icon={Check} size="sm" className="text-[var(--color-accent)]" />}
                  </button>
                );
              })}
            </div>
          </div>
        </ScrollArea>

        <SurfaceFoot className="px-3">
          <Text size="caption" tone="muted">
            check:ui
          </Text>
          <span className="ml-auto">
            <Chip tone="success">0 violations</Chip>
          </span>
        </SurfaceFoot>
      </Surface>
    </div>
  );
}
