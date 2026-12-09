# Witness Desktop — 前端重写设计规格

> 状态：已实现（本文档与代码同步交付）
> 目标：Codex App / Claude Code Desktop / MiniMax Code 同级信息架构与视觉完成度，独立产品，不复刻任何品牌资产。

---

## 1. 技术栈（最终确认）

| 层 | 选择 | 说明 |
| --- | --- | --- |
| 运行时 | **Electron 35** | 保留既有主进程 + preload + stdio JSON-RPC 桥接，不改协议 |
| 构建 | Vite 6 + TypeScript 5.7 | 已有 |
| 样式 | **Tailwind CSS v4** | 用 `@theme` 声明式 token，无 config 文件 |
| 组件 | **shadcn/ui** | Radix 原语 + 本地源码，按工作台密度改造 |
| 图标 | **lucide-react** | 统一 1.5px stroke |
| 动效 | **framer-motion** | 仅用于面板展开/列表进出，120–200ms |
| 终端 | **@xterm/xterm** | 只渲染，数据来自 PTY 后端 |
| 终端后端 | **node-pty**（harness server 内） | 跑在 Node 22 进程，无 Electron ABI 问题 |

依赖新增已获确认：Tailwind + shadcn/ui + lucide-react + framer-motion + xterm + node-pty。

---

## 2. 设计 Token（`src/styles/tokens.css` 为唯一真源）

CSS 变量 + Tailwind `@theme` 双写，组件只引用语义名，不写魔法数字。

### 2.1 颜色

```css
/* 深色（默认） */
--bg-base:      #0B0D10;
--bg-surface:   #12151A;
--bg-elevated:  #1A1F27;
--bg-hover:     #222831;

--border:       rgb(255 255 255 / 0.07);
--border-focus: rgb(255 255 255 / 0.14);

--text-primary:   #E6E8EB;
--text-secondary: #8A93A0;
--text-muted:     #5C6572;

--accent:       #7C9CBF;   /* 唯一强调色，低饱和 */
--accent-dim:   rgb(124 156 191 / 0.14);
--success:      #5FA97F;
--warning:      #C9A227;
--danger:       #C0685E;

/* 浅色 */
--bg-base:      #FBFBFC;
--bg-surface:   #FFFFFF;
--bg-elevated:  #F3F4F6;
--bg-hover:     #EAECEF;
--border:       rgb(0 0 0 / 0.08);
--text-primary: #16181D;
--text-secondary: #5D6673;
--text-muted:   #8B93A0;
--accent:       #4A6E96;
```

强调色**只**用于：选中态、运行中、主按钮、焦点环。不做渐变、不做发光。

### 2.2 圆角 / 间距 / 描边

```
--radius-card: 10px
--radius-control: 8px
--radius-chip: 6px

--space-1: 4px   --space-2: 8px   --space-3: 12px
--space-4: 16px  --space-6: 24px

--border-hairline: 1px
```

分层只用 1px 描边 + 背景色差，不用阴影堆叠。

### 2.3 字体

```
--font-ui:   Inter, "Noto Sans SC", system-ui, sans-serif    13px / 1.5
--font-code: "JetBrains Mono", ui-monospace, monospace       12.5px / 1.6
```

两者独立可配（设置页可改）。UI 字号在紧凑档降为 12.5px。

### 2.4 动效

```
--dur-fast: 120ms
--dur-base: 160ms
--dur-slow: 200ms
--ease: cubic-bezier(0.2, 0, 0, 1)   /* ease-out */
```

流式文本不做逐字动画（会闪烁），只追加文本节点。

### 2.5 密度

`data-density="compact" | "comfortable"` 挂在 `<html>`，通过 CSS 变量覆盖间距与行高，切换不重载。

---

## 3. 数据契约

### 3.1 `HarnessEvent` 联合类型

```ts
type HarnessEvent =
  | { type: 'session_created'; sessionId: string; cwd: string; model: string; at: number }
  | { type: 'status_change'; sessionId: string; status: SessionStatus; at: number }
  | { type: 'message_delta'; messageId: string; role: 'user' | 'assistant'; channel: 'text' | 'reasoning'; delta: string; at: number }
  | { type: 'tool_call_start'; callId: string; name: string; args: string; at: number }
  | { type: 'tool_call_delta'; callId: string; chunk: string; at: number }
  | { type: 'tool_call_end'; callId: string; ok: boolean; summary: string; durationMs: number; at: number }
  | { type: 'approval_request'; approvalId: string; callId: string; toolName: string; reason: string; danger: boolean; at: number }
  | { type: 'approval_resolved'; approvalId: string; decision: ApprovalDecision; at: number }
  | { type: 'diff_updated'; files: DiffFile[]; at: number }
  | { type: 'terminal_output'; terminalId: string; data: string; at: number }
  | { type: 'error'; message: string; advice?: string; retryable: boolean; at: number };
```

### 3.2 单一事件流

```
HarnessEvent[] → reducer → AppState → 组件（纯渲染）
```

- 只有一个 `useHarness()` context，所有组件通过 selector 读取切片
- **任何组件内不得出现字面量假数据**
- MockAdapter 也是一条真实事件流，只是来源是文件

### 3.3 事件 → UI 状态映射

| 事件 | UI 变化 |
| --- | --- |
| `session_created` | 侧栏新增会话项，设为 active，顶栏刷新 cwd/model |
| `status_change` | 侧栏状态点变色；顶栏脉冲点；进度条启停 |
| `message_delta`(text) | 追加到当前 assistant 块，Markdown 增量重排 |
| `message_delta`(reasoning) | 追加到折叠的思考块，summary 取首行 |
| `tool_call_start` | 对话流插入一行折叠条「运行 xxx」，状态=运行中，同时终端面板追加命令行 |
| `tool_call_delta` | 折叠条展开区域内追加输出 |
| `tool_call_end` | 折叠条变「已运行 xxx · 2.3s」，状态=成功/失败 |
| `approval_request` | 对话流插入审批卡（等待态）；顶栏出现待审批徽章；自动滚到底 |
| `approval_resolved` | 审批卡三按钮收起，显示决策结果 |
| `diff_updated` | Changes 面板重算双栏 diff 与统计 |
| `terminal_output` | Terminal 面板写入 xterm |
| `error` | 插入错误卡，可重试；状态转 failed |

### 3.4 三类链路时序

**审批**
```
tool_call_start → approval_request
  → [用户点按钮] → approval_resolved
  → 工具真正执行 → tool_call_delta* → tool_call_end
```

**中断**
```
status_change(running) → [用户点停止]
  → adapter.cancel() → 服务端 abort
  → tool_call_end(ok:false, summary:'aborted')
  → status_change(idle)
```

**重连**
```
adapter 检测断开 → status_change(disconnected) + 顶栏警示
  → 退避重连（250ms → 500ms → 1s → 2s，上限 5 次）
  → 成功：重放未确认事件（按 seq 去重）→ status_change(idle)
  → 失败：error(retryable:true)，提供「重试」按钮
```

### 3.5 适配器切换

`VITE_HARNESS_ADAPTER=mock|real`，或设置页开关（持久化到 localStorage）。
`MockAdapter` 用一份手写的可重放事件流，覆盖全部事件类型。

---

## 4. 信息架构

```
┌──────────────┬───────────────────────────────┬─────────────────────┐
│  Sidebar     │  TopBar                       │  WorkPanel          │
│  240px       │  project · branch · model      │  可拖拽分割          │
│  可折叠到 0   │  permission · usage · ⌘K      │  Changes/Files/     │
│              ├───────────────────────────────┤  Terminal/Preview   │
│  项目分组     │  Conversation                 │                     │
│  会话列表     │  消息流 + 自动滚动              │  标签可拖出成独立窗格   │
│  状态筛选     │                               │                     │
│              ├───────────────────────────────┤                     │
│  设置/账号    │  Composer                     │                     │
└──────────────┴───────────────────────────────┴─────────────────────┘
```

窗口 1440×900，左右面板给最小/最大宽度约束，中间弹性。

---

## 5. 组件清单

| # | 组件 | 文件 | 关键状态 |
| --- | --- | --- | --- |
| 1 | Sidebar | `components/sidebar/Sidebar.tsx` | 折叠、筛选、右键菜单、空态 |
| 2 | SessionRow | `components/sidebar/SessionRow.tsx` | 5 种状态点、置顶、归档、hover 操作 |
| 3 | TopBar | `components/topbar/TopBar.tsx` | 分支、模型选择、权限选择、用量、⌘K |
| 4 | Conversation | `components/conversation/Conversation.tsx` | 空态、骨架、流式中、回到底部 |
| 5 | UserMessage | `components/conversation/UserMessage.tsx` | 附件 chip、hover 操作 |
| 6 | AssistantMessage | `components/conversation/AssistantMessage.tsx` | Markdown 流、光标、hover 操作 |
| 7 | CodeBlock | `components/conversation/CodeBlock.tsx` | 语言标签、行号、复制、折叠 |
| 8 | ToolCallRow | `components/conversation/ToolCallRow.tsx` | 运行中/成功/失败、耗时、展开 |
| 9 | ReasoningBlock | `components/conversation/ReasoningBlock.tsx` | 折叠、流式 summary |
| 10 | FileRefChip | `components/conversation/FileRefChip.tsx` | tooltip 显示完整路径 |
| 11 | ApprovalCard | `components/conversation/ApprovalCard.tsx` | 等待/已决/危险态细边框 |
| 12 | ErrorCard | `components/conversation/ErrorCard.tsx` | 可重试/不可重试 |
| 13 | Composer | `components/composer/Composer.tsx` | 多行、@引用、/命令、拖拽、中断、估算 |
| 14 | MentionMenu | `components/composer/MentionMenu.tsx` | 文件搜索、键盘导航 |
| 15 | SlashMenu | `components/composer/SlashMenu.tsx` | 命令列表 |
| 16 | WorkPanel | `components/workpanel/WorkPanel.tsx` | 标签页、拖拽重排、拖出窗格 |
| 17 | ChangesPanel | `components/workpanel/ChangesPanel.tsx` | 双栏 diff、虚拟滚动、空态 |
| 18 | FilesPanel | `components/workpanel/FilesPanel.tsx` | 树、展开、空态 |
| 19 | TerminalPanel | `components/workpanel/TerminalPanel.tsx` | xterm、未连接态 |
| 20 | PreviewPanel | `components/workpanel/PreviewPanel.tsx` | iframe / 空态 |
| 21 | CommandPalette | `components/CommandPalette.tsx` | ⌘K、模糊搜索 |
| 22 | SettingsDialog | `components/settings/SettingsDialog.tsx` | 明暗/密度/字体/快捷键 |
| 23 | StatusBar | `components/StatusBar.tsx` | 进度条、计时、脉冲点 |
| 24 | Welcome | `components/Welcome.tsx` | 最近项目、快捷入口 |
| 25 | Skeleton | `components/ui/Skeleton.tsx` | 首屏加载 |

---

## 6. 交互状态矩阵

| 状态 | 表现 |
| --- | --- |
| 空态 | 每个面板独立空态文案 + 图标，不用大标语 |
| 首屏加载 | 骨架屏（侧栏 3 行脉冲、对话 2 个块） |
| 流式生成 | 文本逐块追加、末尾光标、顶栏脉冲、可中断 |
| 等待审批 | 卡片进入焦点态、顶栏红点徽章、可选自动滚动 |
| 工具执行中 | 折叠条 spinner + 已耗时 |
| 已完成 | 状态点转绿、耗时定稿 |
| 失败可重试 | 错误卡 + 重试按钮 |
| 网络断开 | 顶栏警示条 + 底部状态条，禁用发送 |
| 大 diff | 虚拟滚动，只渲染视口内行 |
| 长列表 | `content-visibility: auto` + `contain-intrinsic-size` |

---

## 7. 文件树

```
witness-desktop/
├── electron/
│   ├── main.cjs                    # 主进程：窗口 / IPC / spawn harness server
│   └── preload.cjs                 # contextBridge: witness.*
├── src/
│   ├── main.tsx
│   ├── App.tsx                     # 装配布局 + Provider
│   ├── styles/
│   │   ├── tokens.css              # 唯一 token 真源
│   │   ├── tailwind.css            # @import tailwind + @theme
│   │   └── globals.css             # 基础层 + 滚动条 + 焦点
│   ├── types/
│   │   └── harness.ts              # HarnessEvent / AppState / 领域模型
│   ├── state/
│   │   ├── reducer.ts              # 纯函数 reducer
│   │   ├── store.tsx               # useHarness context + dispatch
│   │   └── selectors.ts            # 派生数据
│   ├── adapters/
│   │   ├── types.ts                # Adapter 接口
│   │   ├── mock/
│   │   │   ├── MockAdapter.ts
│   │   │   └── fixture.ts          # 可重放事件流
│   │   └── real/
│   │       ├── RealAdapter.ts      # Electron IPC → JSON-RPC
│   │       └── mapRpcToEvent.ts    # 协议事件 → HarnessEvent
│   ├── lib/
│   │   ├── cn.ts
│   │   ├── format.ts               # 时长 / token / 字节
│   │   ├── markdown.ts             # 轻量 Markdown → 块模型
│   │   └── diff.ts                 # unified diff 解析
│   ├── components/
│   │   ├── ui/                     # shadcn 基础件（本地源码）
│   │   │   ├── button.tsx
│   │   │   ├── tooltip.tsx
│   │   │   ├── dropdown-menu.tsx
│   │   │   ├── dialog.tsx
│   │   │   ├── tabs.tsx
│   │   │   ├── skeleton.tsx
│   │   │   ├── scroll-area.tsx
│   │   │   └── context-menu.tsx
│   │   ├── sidebar/
│   │   │   ├── Sidebar.tsx
│   │   │   ├── SessionRow.tsx
│   │   │   └── SidebarFilters.tsx
│   │   ├── topbar/
│   │   │   ├── TopBar.tsx
│   │   │   ├── ModelPicker.tsx
│   │   │   ├── PermissionPicker.tsx
│   │   │   └── UsageMeter.tsx
│   │   ├── conversation/
│   │   │   ├── Conversation.tsx
│   │   │   ├── UserMessage.tsx
│   │   │   ├── AssistantMessage.tsx
│   │   │   ├── CodeBlock.tsx
│   │   │   ├── ToolCallRow.tsx
│   │   │   ├── ReasoningBlock.tsx
│   │   │   ├── FileRefChip.tsx
│   │   │   ├── ApprovalCard.tsx
│   │   │   ├── ErrorCard.tsx
│   │   │   └── MessageActions.tsx
│   │   ├── composer/
│   │   │   ├── Composer.tsx
│   │   │   ├── MentionMenu.tsx
│   │   │   └── SlashMenu.tsx
│   │   ├── workpanel/
│   │   │   ├── WorkPanel.tsx
│   │   │   ├── PanelTabs.tsx
│   │   │   ├── ChangesPanel.tsx
│   │   │   ├── DiffView.tsx
│   │   │   ├── FilesPanel.tsx
│   │   │   ├── TerminalPanel.tsx
│   │   │   └── PreviewPanel.tsx
│   │   ├── settings/
│   │   │   └── SettingsDialog.tsx
│   │   ├── CommandPalette.tsx
│   │   ├── StatusBar.tsx
│   │   ├── Welcome.tsx
│   │   └── SplitPane.tsx           # 可拖拽分割
│   └── hooks/
│       ├── useAdapter.ts
│       ├── useAutoScroll.ts
│       ├── useKeyboard.ts
│       └── useTheme.ts
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── DESIGN-SPEC.md                  # 本文件
```

---

## 8. harness 侧新增（终端后端）

```
llm-harness/src/server/
├── terminal-service.ts     # node-pty 会话池
└── acp-adapter.ts          # + terminal/create, terminal/input, terminal/resize, terminal/close
                            # + notification: terminal/output, terminal/exit
```

协议：

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `terminal/create` | `{ cwd?, cols, rows }` | `{ terminalId }` |
| `terminal/input` | `{ terminalId, data }` | `{}` |
| `terminal/resize` | `{ terminalId, cols, rows }` | `{}` |
| `terminal/close` | `{ terminalId }` | `{}` |
| `terminal/output` | notification `{ terminalId, data }` | — |
| `terminal/exit` | notification `{ terminalId, code }` | — |

---

## 9. 不复刻清单（合规）

- 无任何产品名作为 UI 文案（只保留产品自身 "Witness"）
- 无第三方 logo、专有图标、品牌色 1:1 复刻
- 图标全部来自 lucide-react，统一 stroke
- 无 emoji 当图标
- 无「大标题欢迎语 + 紫色渐变 + 圆润大卡片 + 居中单列气泡」套路
