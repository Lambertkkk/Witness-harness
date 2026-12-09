# v4 步骤③ 交付：11 个 composites（L2）

> 按 v4 §5 顺序：tokens + 检查脚本 → primitives → **composites** → 逐栏替换 → 验收。
> 步骤① 见 `V4-STEP1-DELIVERY.md`，步骤② 见 `V4-STEP2-DELIVERY.md`。

---

## 0. 一句话结论

业务语义层现在**只写一次**：审批卡、工具行、代码块、错误卡共用同一个 `Panel` 外壳，
侧栏会话行、文件行、命令项共用同一个 `ListRow`，页签的键盘导航也只有一份实现。

---

## 1. 交付的 11 个 composites（`src/ui/composites/`）

| # | Composite | 职责 |
|---|---|---|
| 1 | `Panel` (+`PanelHeader/Body/Section/Footer`, `SectionLabel`) | **带页眉的内容块外壳**，统一 padding 词表 |
| 2 | `ListRow` (+`ListGroup`) | 任何列表里的一行：前置图标 / 状态点 + 标题 + 副标题 + 尾槽 |
| 3 | `TabStrip` (+`TabPanel`, `TabMeta`) | 页签条，选中态是**线**不是填充胶囊；内置方向键导航 |
| 4 | `ActionCluster` (+`CopyAction`) | hover / 键盘聚焦才出现的图标动作簇，含复制反馈 |
| 5 | `Stat` (+`DiffStat`, `KeyValue`) | 数字、`+30 −9` 增删、`标签 值` 行 |
| 6 | `FileChip` (+`InlineCode`) | 行内代码与文件引用 |
| 7 | `FilterRow` | 列表筛选芯片条 |
| 8 | `UsageMeter` | 上下文容量环 |
| 9 | `EmptyState` | 空状态 |
| 10 | `Skeleton` (+`ConversationSkeleton`, `SidebarSkeleton`) | 首屏占位 |
| 11 | — | 上表共 11 个独立单元（Panel 内的 Header/Body/Section/Footer 是它的部件） |

**只由 L1 组合，不含任何样式字面量** —— `pnpm check:ui` 在 84 个文件上验证 0 违规。

---

## 2. 治掉的四个真重复

### 2.1 `Block + header + sections` 被写了四遍

| 组件 | 页眉 padding | 背景 | 外壳 |
|---|---|---|---|
| ToolCallRow | `px-3 py-2` | elevated | Block |
| ApprovalCard | `px-4 py-2.5` | elevated | Block |
| CodeBlock | `h-8 px-3` | elevated | Block |
| **ErrorCard** | `px-3 py` | **canvas（错）** | **自己画的圆角边框** |

`ErrorCard` 是最差的一个：没用 Block，背景取了画布色而不是内容块色，圆角和 padding
都是自己的一套——一个错误从块语言里**掉出去了**。

现在四者都是 `Panel`：页眉 32px / body `px-4 py-3` / section 顶部分隔线 / footer 顶部分隔线。
`tone="danger"` **只换颜色不换几何**，所以错误和正常内容是同一种材质。

### 2.2 `UsageRing` 与 `ProgressRing` 是两份 SVG

两份实现意味着线宽、缓动、阈值变色可能各说各话。`UsageMeter` 现在是
`ProgressRing` 的薄封装——只剩"80% 变琥珀"这一条业务规则。

### 2.3 行内代码样式漂移

`AssistantMessage` 里手写了一份 `<code>`，比 `InlineCode` **少了 `text-secondary`**，
行内代码比正文还响。现在直接用 composite。

### 2.4 `MessageActions` 的复制逻辑与 `CopyAction` 重复

连同 hover 显隐一起收进 `ActionCluster`。顺带修了一个**静默失效**的 bug：
父容器是具名组 `group\/msg`，而 `ActionCluster` 用的是 `group-hover:`（匿名组），
**两者不匹配，动作永远不会出现**。现在动作簇自带 `group`，显隐真的生效。

---

## 3. 顺带修的两个崩溃 / 失效

1. **`/__ui` 直接崩**：`App.tsx` 里 `isUiKitRoute` 在 `TooltipProvider` **之前**
   early-return，而 L1 的 `Tip` 依赖该 provider。基准页一 hover 就抛
   `Tooltip must be used within TooltipProvider`。现在两条路径都包 provider。

2. **`ActionCluster` 的 `require()`**：初稿在 ESM 里用了 `require("lucide-react")`，
   Vite 下必然失败，改成静态 import。

---

## 4. `/__ui` 新增 Composites 分区

六个分区：Surface / Type / Controls / Feedback / **Composites** / Layout。

Composites 分区展示真实组合而非孤立基元：
- **Panel**：审批卡（default + footer 决策）、可交互工具行（chevron + 页眉按钮 + section）、危险错误卡
- **ListRow**：侧栏分组会话（状态点 + 选中态 + 尾部时长）与文件行（图标 + 副标题 + `DiffStat`）
- **TabStrip**：4 个页签带计数；**FilterRow**：3 个筛选芯片
- **Stat & chips**：`+30 / −9 / 62%`、`KeyValue`、`FileChip`、`InlineCode`
- **Skeleton**：占位块 + hover 动作簇

---

## 5. 验证结果

| 检查 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | ✅ 0 错误 |
| `pnpm run check:ui` | ✅ **84 文件 / 0 违规**（步骤② 是 74） |
| `pnpm exec vitest run` | ✅ **23 tests passed** |
| `pnpm run build` | ✅ 6.83s |
| `/__ui` Composites | ✅ 六分区渲染完整，无崩溃 |
| 主应用 `/` | ✅ 对话区四个面板 + 工作面板页签正常 |

---

## 6. 下一步（步骤④）

**逐栏替换**：左栏 → 中栏 → 右栏 → 首页，每步截图验收。
把 `src/components/**` 里残留的样式类继续下沉到 L1/L2，让 feature 层只剩
"放什么内容"，不再决定"长什么样"。

之后步骤⑤ **栅格取色验收**：
- `x=100 / 800 / 1400` 三个采样点必须是**三个不同 hex**（三栏分明）
- 每栏 `y=100 / 400 / 800` 三个采样点必须是**同一个 hex**（栏内没有横向色带）
- 25% 缩放眯眼 ≥3 层
- 8 处按钮同一身份
