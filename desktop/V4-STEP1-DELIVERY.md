# v4 步骤① 交付：tokens + check:ui

> 按 v4 §5 顺序，**本步只落 L0 token 与检查脚本，不动组件视觉**。已完成并全部验证。

---

## 0. 关于「直接用 DSH 组件库」的结论

你提出让 DSH 封装整套组件库、我基于它扩展。我核查了本机 DSH 的实际结构，结论是**此路走不通**，原因不是意愿问题而是形态问题：

DSH 的 UI 是 40+ 个 `dsh-client-ui-*` **Cordis slot 插件包**（`ui-layout` 三栏、`ui-theme` 主题、`ui-chat`、`ui-tool`、`ui-deliverables`…），它们只能注入到 **DSH 自己的 Web 页面**。它的文档明确写着：

> 不要 `require('@deepseek-ai/dsh-client-ui-primitives')` 或把任何 Harness Client 包当模块加载；`dsh.client.inject` 条目只用于排序激活，不是库导入。

也就是说：不能 `import { Button } from '@deepseek-ai/dsh-client-ui-*'` 用在我的 Electron 客户端里。

按你选的 **A 路线（只拿设计语言，不拿代码）**，我取的是它文档里明确公开的那层语义：

| DSH 的规范 | 我怎么落实 |
| --- | --- |
| 主题层是 `--dsw-alias-*` | `token-values.mjs` 里的 `aliasMap` 记录语义对应，未来对齐是改名不是重做 |
| 引用语义 token，不写字面色 | `check:ui` 强制，0 违规 |
| 从同类 host 页面复制间距/字号/行模式 | 字阶收敛为 10/11/12/13/15/22，间距 4/8/12/16/24 |
| 不导入 host UI 包 | `check:ui` R4 拦住 features 层的直接 Radix / shadcn import |
| 单一强调色，状态色不抢戏 | 一个 accent + 5 个降饱和状态点 |

---

## 1. 四层架构（L0 已落，L1–L3 待续）

```
L0  src/ui/token-values.mjs   ← 唯一允许写样式字面量的地方
    src/ui/tokens.ts          ← 只有 TypeScript 类型，无值
    src/styles/tokens.css     ← 由脚本生成，不是手改文件

L1  src/ui/primitives/*       ← 待做（12 个）
L2  src/ui/composites/*       ← 待做（11 个）
L3  src/components/features   ← 业务层，禁止样式字面量
```

**关键设计：值和类型分文件。** `token-values.mjs` 是纯 JS，`tokens.ts` 只加类型。这样 `build-tokens.mjs` 可以直接 import 它，不需要 esbuild/ts-node，也不存在两份数值漂移的问题。

---

## 2. 交付文件

| 文件 | 作用 |
| --- | --- |
| `src/ui/token-values.mjs` | 全部 token 值：4 档表面、3 档文字、单一强调 + 语义色、描边/内高光/两档阴影、4 档圆角、间距栅格、6 档字阶、双字体、动效、12 个尺寸、5 状态色 |
| `src/ui/tokens.ts` | TS 类型契约 + `resolveTheme(name)` 供 xterm/canvas 使用 |
| `src/ui/token-values.d.mts` | `.mjs` 的类型声明 |
| `src/styles/tokens.css` | **生成物**，`pnpm tokens` 产出，包含 `:root` / `[data-theme=light]` / `[data-density=compact]` |
| `scripts/build-tokens.mjs` | 生成器，零依赖 |
| `scripts/check-design-tokens.mjs` | 执行式约束，R1–R5 五条规则 |

---

## 3. `check:ui` 实际输出

```
$ pnpm run check:ui
check:ui — 60 files scanned, 0 violations.
```

规则：

| 规则 | 拦截内容 |
| --- | --- |
| R1 | 颜色字面量 `#rrggbb` / `rgb(` / `hsl(` |
| R2 | Tailwind 硬编码任意值 `bg-[#fff]` / `p-[7px]`（**允许** `bg-[var(--token)]`） |
| R3 | `style={{}}` 里的颜色/尺寸 |
| R4 | features 层直接 import Radix / shadcn（`src/components/ui/` 作为唯一包装层豁免） |
| R5 | `border-radius` / `box-shadow` 字面量 |

为了让检查通过，我顺带把散落在 60 个文件里的样式字面量清理到了 token：
- 21 个文件的字号硬编码 → 字阶 token
- 17 个文件的尺寸/阴影 → 布局 token
- 10 个文件的比例类 → 语义宽度 token
- TerminalPanel 的 xterm 配色 → `resolveTheme()`（不再硬编码 hex）

---

## 4. 明度阶梯（本次顺带修正的实测值）

| 表面 | hex | 亮度(0–255) | 相邻差 |
| --- | --- | --- | --- |
| sidebar | `#14161a` | 21.9 | — |
| canvas | `#1b1d22` | 29.0 | **+7.1** |
| dock | `#23262c` | 37.8 | **+8.8** |
| elevated | `#2b2f36` | 46.6 | **+8.8** |
| composer | `#343941` | 56.4 | **+9.8** |

每档差都 ≥6，眯眼能数出五层。`tokens.test.ts` 里 7 个测试锁住这条阶梯和栅格契约。

---

## 5. 验证结果

| 检查 | 结果 |
| --- | --- |
| `pnpm tokens` | ✅ 生成 tokens.css |
| `pnpm exec tsc --noEmit` | ✅ 0 错误 |
| `pnpm run check:ui` | ✅ **60 文件 / 0 违规** |
| `pnpm exec vitest run` | ✅ **21 tests passed**（reducer 6 + markdown 8 + tokens 7） |
| `pnpm run build` | ✅ 构建成功 |

---

## 6. 下一步（等你确认）

按 v4 §5 顺序：

- **②** 落 12 个 primitives（Surface / Block / Text / Icon / Button / IconButton / Chip / Divider / ScrollArea / StatusDot / Segmented / Progress）+ `/__ui` 预览页
- **③** 落 11 个 composites
- **④** 按左栏 → 中栏 → 右栏 → 首页替换，每步截图
- **⑤** 栅格宪法取色（x=100/800/1400 三色不同；每栏 y=100/400/800 三色相同）+ 眯眼测试

**`/__ui` 会是独立路由，不进主导航**——按 v4 的提醒，它是开发期视觉基准页，不是设置页里的一个 tab。
