# 视觉修订对照表（v1 → v2）

> 依据 `Witness桌面客户端UI提示词_v2.md`。
> 本轮**只改视觉层与演示内容层**，不动三栏信息架构、组件文件名、HarnessEvent 数据契约、数据流。
> 先看这张表 + `src/styles/tokens.v2.proposal.css`，确认后我再动组件。

---

## 诊断

v1 的问题不是配色错，是**全空态 + 无表面分层 + 控件无规格**。
三栏骨架是对的，不该改成 MiniMax Code 那种大首页。

---

## 1. 表面分层

| 项 | 改前（v1 实测） | 改后（v2 目标） |
| --- | --- | --- |
| 底色 | 整屏 `#0b0d10` 一块纯黑，三段靠 1px 竖线硬切 | 三层材质：base `#101114` / sidebar `#16181C` / canvas `#1A1C20` / elevated `#22252B` |
| 卡片 | 只有 1px 描边，无阴影无高光 | 1px `rgba(255,255,255,.08)` 描边 + 顶部 1px `rgba(255,255,255,.05)` 内高光 + `0 1px 2px rgba(0,0,0,.35)` |
| 浮层 | `0 8px 28px` 偏软 | `0 12px 40px rgba(0,0,0,.45)` |
| 禁止项 | — | 纯 #000 / 彩色发光 / 渐变 / 玻璃拟态 |

**改动范围**：`tokens.css` + 各处 `bg-[var(--color-surface)]` 改引 `sidebar`/`canvas` 语义名。

---

## 2. 控件级尺寸表

| 项 | 改前（v1 实测） | 改后（v2 目标） |
| --- | --- | --- |
| 窗口 chrome | **保留原生 File/Edit/View/Window/Help 菜单栏**（截图可见），与自绘 titlebar 叠成两层 | 自绘 titlebar `38px`，`Menu.setApplicationMenu(null)` 隐藏原生菜单 |
| 顶栏 | `h-11`（44px）✅ 但元素 gap 不统一，无竖分隔线 | 44px / 左右 padding 16 / gap 8 / 组间 `1px × 24px` 竖线 |
| 侧栏 item | `--row-height: 34px`，圆角 6px，无左指示条 | 32px 高 / 6px 圆角 / 左 padding 10 / 选中态 = `rgba(255,255,255,.06)` + **左侧 2px 强调色指示条** |
| 侧栏分组标题 | 11px 但无 letter-spacing | 11px·600 / uppercase / letter-spacing `.06em` / margin 12·6 |
| 主输入框 | 最小高 44px，圆角 8px，单行 toolbar | 最小高 **96px** / 圆角 **14px** / padding 14·16 / **上下两行 toolbar** / 图标按钮 28×28 |
| 能力 chips | **不存在** | 32px 高 / 999px 圆角 / 1px 描边 / 14px 图标 + 12px 文字 / gap 8 |
| 卡片网格 | **不存在** | 3 列 / gap 16 / 12px 圆角 / 缩略图 16:9 / 标题 13px |
| 字阶 | 散落 `text-[11px]` `text-[12px]` `text-[12.5px]` `text-[13px]` `text-[13.5px]` `text-[14.5px]`，无统一档位 | 收敛为 10 / 11 / 12 / 13 / 15 / 22 六档，中文不设 letter-spacing |
| 图标 | 散落 `size={10}` `{11}` `{12}` `{13}` `{14}`，stroke 默认 | 全量 lucide **16px stroke 1.5**，禁 emoji，禁实心/线性混用 |
| 动效 | `120/160ms cubic-bezier(.2,0,0,1)` | `150ms cubic-bezier(.2,.8,.2,1)`；hover 只改背景与描边；focus 2px ring + 2px offset |
| 圆角 | 卡片 10px | 卡片 **12px** |

---

## 3. 演示内容饱满度

| 区域 | 改前（v1 实测） | 改后（v2 目标） |
| --- | --- | --- |
| 侧栏 | **4 条会话**（含主会话），仅 2 个项目、状态覆盖不全 | **6 条会话 / 2 个项目**，覆盖运行中·等待批准·已完成·失败·已归档，任务名真实感（`重构 auth-middleware 的 token 刷新`、`修复 CI 里 flaky 的 upload 测试`） |
| 对话流 | 已有用户消息 + 思考 + 2 工具 + 审批卡 + 代码块 ✅ | 补齐：代码块带行号 ✅、工具耗时 ✅；微调文案更像真实仓库 |
| Changes | **2 个文件，最长 8 行，其中一个只有 8 行** | **3 个文件，各 ≥8 行**，左删右加双栏、行号、+/- 底色 |
| Terminal | mock 有 6 行 ✅ 但无 warning | 6 行构建输出 **含 1 条 warning** |
| Files | 树来自 diff 路径，未默认展开 | **默认展开 2 层** |
| Preview | **"没有可预览的地址" 纯文字** | **纯 CSS 画页面骨架**（标题栏 + 侧栏 + 卡片网格），不是灰方块 |
| 首屏 | **全空态**（Welcome 页，无会话内容） | **默认打开一个「进行中」会话**，直接看到饱满对话流 |

全部走 `MockAdapter` 可重放事件流，组件内零硬编码，数据契约不变。

---

## 4. 欢迎页

| 项 | 改前（v1 实测） | 改后（v2 目标） |
| --- | --- | --- |
| 结构 | `Sparkles 13px` + `13px/600` 项目名 + "准备就绪" + 三条灰条按钮 | 上方 28px 品牌字标 + 居中 **22px/600** 克制欢迎语 + **大 composer（96px）** + 横向能力 chips + **3 列最近项目卡片网格** |
| 重心 | 顶部对齐，下方大片纯黑 | 垂直中线附近，不留大面积空白 |

---

## 5. 空态

| 项 | 改前 | 改后 |
| --- | --- | --- |
| Changes | `没有文件变更` 一行灰字 | 带 1px 描边的居中容器（max 240px）= 20px 线性图标 + 13px 说明 + 12px 次级 action |
| Files | `暂无文件` 一行灰字 | 同上规格 |
| Preview | `没有可预览的地址` 一行灰字 | 同上规格 |

---

## 6. 顶栏与侧栏收尾

| 项 | 改前 | 改后 |
| --- | --- | --- |
| 顶栏左 | 项目名 · 目录 · 分支 · 模型 · 权限，已齐但无竖分隔 | 五单元 + 组间 1px×24px 竖线 |
| 顶栏右 | 用量条 + Mock/Live + ⌘K | **上下文用量环** + Live 状态点 + ⌘K，竖线分隔 |
| 侧栏底部 | 只有 "本地" 文字 + 设置齿轮 | **本地/云端 segmented** + 设置齿轮 + 账号头像 + 名称 + 通知点 |
| 浮标 | — | 移除任何不属于本产品的绿色浮标/吉祥物 |

> 注：v1 截图里**没有**绿色浮标，这条是预防性约束。

---

## 7. tokens 变更摘要

已在 `src/styles/tokens.v2.proposal.css` 落盘，关键 diff：

```
表面   +sidebar #16181C  +canvas #1A1C20   base #0b0d10 → #101114
描边   +inner-highlight rgba(255,255,255,.05)
圆角   card 10px → 12px   +pill 999px  +composer 14px
阴影   v1 无卡片阴影 → +card 0 1px 2px   +overlay 0 12px 40px
字阶   v1 散落 → +caption 10 / +group 11 / +meta 12 / +body 13 / +section 15 / +welcome 22
控件   +titlebar 38 / +topbar 44 / +sidebar-item 32 / +composer-min 96 / +icon-button 28 / +chip 32
图标   +icon-size 16 / +icon-stroke 1.5
动效   cubic-bezier(.2,0,0,1) → (.2,.8,.2,1)；120/160ms → 150ms
```

---

## 8. 执行计划（确认后按序）

1. 替换 `tokens.css`；引入 `--color-sidebar` / `--color-canvas` 语义层
2. 隐藏原生菜单栏 + 自绘 38px titlebar
3. 组件引用尺寸 token（侧栏 item、顶栏分组、选中指示条）
4. 重写 Welcome 页（品牌字标 + 22px 欢迎语 + 大 composer + chips + 3 列卡片）
5. 扩充 mock fixture（6 会话 / 3 文件 diff / terminal warning / files 展开 2 层）
6. Preview 改纯 CSS 页面骨架
7. 三个空态统一规格
8. 侧栏底部 segmented + 账号区
9. 1440×900 单屏自检，列出仍不达标项继续修

---

## 9. 需要你确认的三点

1. **原生菜单栏是否移除**？v2 要求自绘 38px titlebar 且隐藏 File/Edit/View/… 菜单。移除后窗口快捷键仍可用，但菜单项消失。
2. **首屏默认打开「进行中」会话**，意味着不再默认显示 Welcome 页；Welcome 只在「新建会话」时出现。是否确认？
3. **卡片网格缩略图**：v2 要求 16:9 缩略图。这些卡片是「最近项目」，我打算用**纯 CSS 渐变几何图形**做缩略图（不使用真实截图，避免与任何产品视觉雷同）。是否接受？

确认后我按 §8 顺序执行，不改数据流与文件结构。
