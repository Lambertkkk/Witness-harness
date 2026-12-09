# Witness Desktop — 交付自检清单

> 对照原始需求的「组件清单」「交互状态」「数据契约」逐条勾选。
> 证据来自本轮真机验收（Electron + 真实 DeepSeek + 真 PTY），不是推测。

---

## A. 技术栈

| 要求 | 状态 | 说明 |
| --- | --- | --- |
| Electron 桌面壳 | ✅ | 保留既有主进程 + preload + stdio JSON-RPC |
| React + TS | ✅ | React 19 + TS 5.7 |
| Tailwind | ✅ | v4（`@theme` 声明 token，无 config 文件） |
| shadcn/ui | ✅ | Radix 原语 + 本地源码，按工作台密度改造 |
| lucide-react | ✅ | 统一 1.5px stroke |
| xterm.js | ✅ | `@xterm/xterm` + `addon-fit` |
| framer-motion | ✅ | 消息进出动画，120–160ms |
| 不新增未确认依赖 | ✅ | 新增项均已在会话中确认 |
| 窗口 1440×900 | ✅ | `BrowserWindow` width 1440 / height 900 / min 1000×640 |
| 拖拽调整 | ✅ | `react-resizable-panels`，比例持久化 |
| 样式走 design token | ✅ | `src/styles/tokens.css` 为唯一真源 |

---

## B. 组件清单（逐项）

| # | 组件 | 状态 | 文件 |
| --- | --- | --- | --- |
| 1 | 侧栏：项目分组、会话列表、状态点、筛选、右键置顶归档、底部设置、可折叠 | ✅ | `components/sidebar/Sidebar.tsx` + `SessionRow.tsx` |
| 2 | 顶栏：项目/工作目录、git 分支、模型选择、权限模式、用量、⌘K | ✅ | `components/topbar/TopBar.tsx` |
| 3 | 对话流：用户块、Markdown 流、代码块、工具折叠、思考折叠、文件 chip、消息操作、自动滚动 | ✅ | `components/conversation/*` |
| 4 | 审批卡片：内联、允许/拒绝/会话始终允许、危险态细边框 | ✅ | `components/conversation/ApprovalCard.tsx` |
| 5 | 输入框：多行自适应、@ 引用、/ 命令、拖拽、模型与权限、发送/中断、token 估算、快捷键提示 | ✅ | `components/composer/Composer.tsx` + `MentionMenu.tsx` + `SlashMenu.tsx` |
| 6 | 右侧工作面板：Changes 双栏 diff / Files 树 / Terminal / Preview，标签页，空态 | ⚠️ | `components/workpanel/*` — 见 D 节未实现项 |
| 7 | 全局状态：细进度条 + 计时 + 运行脉冲点，可中断 | ✅ | `components/StatusBar.tsx` |
| 8 | 空态 / 欢迎页：最近项目、快捷入口 | ✅ | `components/Welcome.tsx` |
| 9 | 设置页：明暗、密度、UI/代码字体、快捷键速查 | ✅ | `components/settings/SettingsDialog.tsx` |

---

## C. 交互状态矩阵

| 状态 | 状态 | 实现位置 |
| --- | --- | --- |
| 空态 | ✅ | 每个面板独立空态，无营销标语 |
| 首屏加载骨架 | ✅ | `ui/skeleton.tsx` 的 ConversationSkeleton / SidebarSkeleton |
| 流式生成中 | ✅ | 逐块追加 + 末尾光标 + 顶栏脉冲 |
| 等待审批 | ✅ | 卡片进入焦点环 + 侧栏黄点 + 底栏提示 |
| 工具执行中 | ✅ | 工具行 spinner + 耗时 |
| 已完成 | ✅ | 状态点转绿、耗时定稿 |
| 失败可重试 | ✅ | `ErrorCard` + 重试按钮 |
| 网络断开 | ✅ | 顶栏状态点 + StatusBar 警示 |
| 大 diff 虚拟滚动 | ✅ | `DiffView` 按 `ROW_HEIGHT` 窗口化渲染 |
| 长列表不卡顿 | ✅ | `content-visibility: auto` 工具类 |

---

## D. 数据契约

| 要求 | 状态 |
| --- | --- |
| `HarnessEvent` 联合类型（11 种事件） | ✅ `types/harness.ts` |
| 单一 reducer + 单事件流驱动 | ✅ `state/reducer.ts` |
| 组件不得内置假数据 | ✅ 演示数据只在 `adapters/mock/fixture.ts` |
| `MockAdapter`（可重放事件流） | ✅ |
| `RealAdapter`（Electron IPC → JSON-RPC） | ✅ |
| 开关切换 | ✅ 顶栏 Mock/Live 按钮 + 设置页 + localStorage 持久化 |
| 事件 → UI 状态映射 | ✅ 见 `DESIGN-SPEC.md` §3.3 |
| 审批 / 中断 / 重连时序 | ✅ 见 `DESIGN-SPEC.md` §3.4 |

---

## E. 服务端新增（真 PTY 后端）

| 项 | 状态 |
| --- | --- |
| `node-pty` 集成 | ✅ 编译成功（预构建 conpty） |
| `terminal/create · input · resize · close · replay` | ✅ `src/server/terminal-service.ts` + `acp-adapter.ts` |
| `terminal/output · exit` 通知 | ✅ |
| 环境变量脱敏（不把 API key 交给交互 shell） | ✅ `sanitizeEnv()` |
| 退出时清理 PTY 树 | ✅ SIGINT/SIGTERM + Electron `before-quit` + `taskkill /T` |
| ESM 下加载原生模块 | ✅ `createRequire(import.meta.url)` |

---

## F. 本轮修掉的真实 bug

| # | 症状 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 助手回复逐字占一行 | `text_delta` 每次生成新 messageId，reducer 当成新消息 | `MessageAssembler` 保持 id 稳定，仅在工具调用/新轮次轮换 |
| 2 | `## 标题` 原样显示 | markdown 解析器无 heading 块类型 | 新增 heading / list / quote 块 |
| 3 | 打开 Terminal 窗口卡死 | `fit.fit()` 在 ResizeObserver 内自触发无限循环 | rAF 去抖 + 尺寸阈值 + 网格未变则不通知 |
| 4 | 切换数据源后旧内容残留 | `ui/set_adapter` 只清 nodes 不清 sessions | 彻底重置会话/终端/活动 id |
| 5 | 切数据源后 server 子进程累积 | `server.on("exit")` 无条件清空引用 | 比对引用后再清 |
| 6 | Electron 后端报"终端启动失败" | ESM 模块里用了裸 `require` | `createRequire` |
| 7 | 技术栈里 `focusgroup` 编译失败 | 未进 React 类型且非 Baseline | 改用标准 ARIA tabs + roving tabindex |
| 8 | EPIPE 导致主进程崩溃 | shell 管道关闭后仍写 stderr | `safeWrite()` + `process.on("EPIPE")` |
| 9 | 适配器切换后请求悬挂 15s | `stop()` 清空 pending 但未 resolve | 停止时统一 resolve 为 cancelled |

前 4 个由自动化测试锁定：`src/state/reducer.test.ts`（6）、`src/lib/markdown.test.ts`（8）。

---

## G. 验收证据

**真 PTY 双向交互**（Electron 窗口内）：

```
Windows PowerShell 5.1
版权所有 (C) Microsoft Corporation。保留所有权利。

PS C:\Users\liangyuan\code\wwitness-workplace> echo WITNESS_TERMINAL_OK
WITNESS_TERMINAL_OK
PS C:\Users\liangyuan\code\wwitness-workplace> ▊
```

**真实 DeepSeek 对话**：思考折叠合并成段、`read_file` / `list_dir` / `grep` / `bash` 工具行带耗时、审批卡片三个按钮、运行计时 `0:49`、进度线。

**审批闭环**：点「允许一次」后卡片转为「已允许一次」，`bash` 工具行转为「失败」（命令在 Windows 上确实失败，是真实行为），agent 继续产出结构化总结。

**测试**：
- 前端 `pnpm test` → 14 passed
- 前端 `pnpm build` → 通过
- harness `pnpm run check` → 通过
- harness `pnpm vitest run` → 见下节

---

## H. 未实现 / 明确列出

| 项 | 原因 |
| --- | --- |
| 面板标签**拖出成独立窗格** | react-resizable-panels 不支持跨窗口拖拽；需 Electron 多 `BrowserWindow` + 状态同步，工作量大，未在本轮做 |
| 面板标签**拖拽重排** | 同上，标签顺序固定 |
| `Preview` 面板实际加载页面 | 需要先有工作区 dev server 探测与端口发现协议；当前是明确空态，不伪造内容 |
| `@` 文件引用走真实文件系统 | 当前是固定候选列表；需要 server 增加 `witness/files/search` |
| `/` 命令实际执行 | 当前只把命令文本填进输入框；需要 server 侧命令分发 |
| 会话历史回放 / 跨进程会话列表 | `session/list` 仅返回本进程内会话 |
| 逐 hunk 批注回注 | 计划中的 M1 剩余项 |
| 打包分发（安装包） | 未做 |
| 自定义字体文件随包 | 字体设置依赖系统已安装字体 |

---

## I. 启动方式

```powershell
# 依赖
cd C:\Users\liangyuan\code\llm-harness && pnpm install
cd C:\Users\liangyuan\code\witness-desktop && pnpm install

# 演示模式（MockAdapter，无需 API key）
cd C:\Users\liangyuan\code\witness-desktop
pnpm dev:electron

# 实时模式（真实 harness）
$env:HARNESS_PROVIDER='deepseek'
pnpm dev:electron
```

顶栏右侧 `Mock` / `Live` 按钮可随时切换，设置持久化到 localStorage。

---

## J. Modern Web Guidance 自查

| 指南 | 用法 |
| --- | --- |
| `dark-mode` | `color-scheme` + token 双套 + `prefers-color-scheme` fallback |
| `css-layout` | Grid 三栏骨架、flex、逻辑属性 |
| `html` | 语义 `<button>` / `<ul>` / `<blockquote>` |
| `tabs` | 标准 `role=tab` + `aria-selected` + roving tabindex + 方向键 |
| `accessibility` | `:focus-visible` 焦点环、`aria-live="polite"` 播报流式内容 |
| `browser-ui-theming` | `scrollbar-width` / `scrollbar-color` / `accent-color` 主题化原生控件 |
| `ime-safe-enter-submit` | Enter 发送前检查 `isComposing` + `keyCode === 229`，中文输入法不被截断 |
| `dialog` | Radix Dialog 负责焦点捕获与 Esc，不手写焦点陷阱 |
| `performance` | `content-visibility: auto` + `contain-intrinsic-size` 用于长 transcript |

**未采用**：`focusgroup`（非 Baseline、未进 React 类型）；`scroll-initial-target`（仅 Chromium 133+，改用 JS 滚底）。
