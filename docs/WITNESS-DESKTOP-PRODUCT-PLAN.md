# Witness Desktop 客户端产品开发计划

> 日期：2026-12-08。目标：为现有 `witness-harness`（`Witness-harness` CLI）设计一个 **Windows 优先、本地桌面 GUI 客户端**的完整产品与工程计划。
>
> 输入：六路市场调研 + 协议专项调研 + 桌面 UI/UX 专项调研 + 现有源码审查。
>
> 本文是**决策与路线文档**：先给结论，再给市场依据、架构、里程碑、验收与风险。

---

## 0. 一页结论（TL;DR）

| 问题 | 结论 |
|---|---|
| 产品定位 | **Witness Desktop = witness harness 的本地 agent 工作台**，不是"把终端包一层 GUI"。第一版只做"一个项目里多个可审阅、可打断、可回滚的 agent 会话"。 |
| 核心形态 | **三栏工作台**：左会话/项目树，中对话与工具流，右 Diff / Plan / 终端 / 预览 dock。 |
| 桌面壳 | **Electron 薄壳 + Web SPA 复用**。Electron 只管进程、托盘、通知、单实例、密钥与自动更新；UI 全部由同一套 Web 前端渲染。Tauri 作为 v2 评估，不做 v1。 |
| 协议 | **ACP 为客户端主协议，MCP 为工具平面，自家 `witness --server` JSON-RPC 藏在 adapter 后**。ACP v1 为基线，v2 并行跟进；A2A 暂缓。 |
| 内核接入 | 不重写 core。把 `AgentLoop.run(RunInput)` 暴露成 `witness --server`，把 `askApproval/steering/followUp/onEvent` 映射成协议能力。 |
| 首版重点 | 流式对话与工具可视化、审批与权限、Diff 与工作区、会话管理与历史回放。 |
| 不做 | 跨 harness 聚合、Team Mode、插件市场、手机远程、Design Mode、Tauri 重写、A2A、OS 级沙箱。 |
| 里程碑 | M0 协议骨架（1 周）→ M1 可聊可批可看 diff（3–4 周）→ M2 多会话/回放/worktree（2–3 周）→ M3 发布（1–2 周）。 |
| 最大风险 | 把"协议适配"和"UI 状态装配"做厚了。对策：协议先行但不抽象过度；ConversationNode reducer 从第一天做增量。 |

**一句话**：**抄 Codex 的三栏工作台与协议消息语义、DSH 的 Electron 薄壳 + Web 复用 + 会话投影、Antigravity 的 Plan/Artifact 审阅、opencode/Zed 的审批三选与工具归组；内核完全复用 witness-harness。**

---

## 1. 市场格局：2026 年的 harness 客户端是什么样

### 1.1 三类参与者

| 类型 | 代表 | 特征 |
|---|---|---|
| 商业闭源/大厂 | Claude Code Desktop、Cursor 3、Windsurf/Devin Desktop、GitHub Copilot CLI、Antigravity 2.0、Codex App、Gemini CLI | CLI + IDE 插件 + 桌面 app + Web 多入口；桌面端是"多 agent 指挥中心"；交互围绕 worktree、审批、diff/artifact 审阅 |
| 开源 TS | DSH、opencode、pi、gemini-cli、OpenHands(TS)、AionUI、cline、Roo Code | core 无 UI 依赖；typed protocol；Web/Desktop 共享前端；事件流 + 投影；CLI/TUI 只是 surface 之一 |
| 开源非 TS | Codex(Rust)、goose(Rust)、crush(Go)、hermes-agent(Python)、mini-swe-agent(Python)、Aider(Python) | 单二进制或强 SDK；语义化协议优先；OS 沙箱/primitives；TUI 工程化或研究友好 |

### 1.2 五个收敛信号

1. **三栏工作台成为事实标准**：左会话/项目，中对话，右审阅（Diff/终端/预览）。Codex App、Cursor Agents Window、Antigravity Agent Manager、DSH Desktop 社区壳都收敛到这一形态。
2. **独立 agent surface 从 IDE 中分化出来**：Cursor 3 Agents Window、Antigravity 2.0（明确"没有 IDE"）、VS Code Agents window，都是与编辑器并列的第二主界面。
3. **Git worktree = 并行隔离通用解法**：同项目多任务必须隔离，Codex/Cursor/Zed/VS Code 都内建 worktree 支持。
4. **Artifact / Plan 成为一等审阅对象**：Antigravity 把 plan、diff、截图、浏览器录屏作为可批注、可审批的结构化交付物；用户审高层结果而不是盯每一步工具调用。
5. **审批产品化**：opencode 的 Deny / Allow Once / Allow Always，Zed 的正则权限规则与优先级，VS Code 的 session/workspace/user 三档，Codex 的输入框下方策略选择器——权限从弹窗变成常驻、可治理的 UI。

### 1.3 各产品可模仿点（精华）

| 产品 | 可模仿点 |
|---|---|
| **Codex App** | 三栏工作台；thread-per-project；Local/Worktree/Cloud 模式切换；diff 行内评论；`turn/diff/updated` 聚合 diff；按版本生成协议 schema。 |
| **DSH Desktop** | Electron 薄壳承载完整 Web 应用；Node IPC 只传 boot/ready/fatal/shutdown；credential 只在主进程；会话日志为唯一真源；ConversationNodeDefinition 增量装配。 |
| **MiniMax Code** | 三个入口（TUI/exec/acp）共用进程内 runtime；能力租约（turn 开始冻结工具视图）；历史五步提交；工具结果 tail 二次校验。 |
| **Antigravity** | Artifact 作为一等审阅对象；plan 选中文本行内批注 + chip 回注；内置浏览器录屏回放；团队角色分工（后置）。 |
| **opencode** | 每 session 一个 tab、并行 agent；server 统一 HTTP/SSE + protocol 包；桌面与 Web 共享 app；审批三选；工具归组折叠。 |
| **Zed / VS Code Agents** | Inbox "waiting on you" 状态；正则 tool permissions；chat 可排队/steer；hunk accept/reject；多 harness ACP 接入。 |
| **Claude Code Desktop** | Preview→Review→Merge 闭环；side chat 读主线程上下文但不污染主线程。 |
| **Cursor 3** | Agents Window 与 IDE 并列；`/worktree` + `/best-of-n`；Design Mode 视觉标注（后置）。 |
| **crush / goose / hermes** | HTTP+SSE client/server；ACP/MCP-first；一个核心多入口；CLI/桌面/网关共享状态机。 |

---

## 2. 现有 witness-harness 审计：已经具备的底座

### 2.1 核心资产（直接复用，不重写）

| 能力 | 代码位置 | 说明 |
|---|---|---|
| 事件日志 | `src/core/session.ts`、`src/core/types.ts` | append-only JSONL，`surface/replace` 只遮蔽不删除；`deriveMessages()` 投影。 |
| Agent 循环 | `src/core/loop.ts` | `AgentLoop.run(RunInput)`；turn/step、双 inbox、死循环检测、预算自动续跑、崩溃恢复都实现。 |
| 工具系统 | `src/tools/*`、`src/core/pathlock.ts` | 11+ 工具、路径读写锁、沙箱与审批链、PTC/run_script。 |
| 上下文压缩 | `src/core/compression.ts` | 落盘 + 裁剪 + LLM 摘要；真实 prompt_tokens 触发。 |
| 回滚 | `src/core/checkpoint.ts` | lazy CoW shadow-git；`/undo` 原子回滚对话+磁盘。 |
| MCP / Skills | `src/core/mcp.ts`、`src/core/skills.ts` | stdio MCP client、Markdown skills registry。 |
| 配置 | `src/core/config.ts`、`src/core/user-config.ts` | 多 provider、CLI override、持久化配置。 |
| TUI | `src/ui/*`、`src/cli.ts` | 无闪烁行级重绘、思考折叠、补全、审批交互。 |

### 2.2 对桌面化最关键的事实

`RunInput`（`src/core/loop.ts:74`）已经包含桌面客户端需要的所有钩子：

```ts
type RunInput = {
  prompt: string;
  attachments?: ContentBlock[];
  signal: AbortSignal;
  requestAbort?: () => void;
  askApproval: (callId, name, reason, opts?) => Promise<ApprovalAnswer>;
  steering?: () => string | undefined;
  followUp?: () => string | undefined;
  onEvent?: (e: StreamEvent) => void;
  onTodos?: (todos) => void;
  ...
};
```

这意味着：
- **审批**：`askApproval` → 协议 server request（ACP `session/request_permission` / 自家 `approval/request`）。
- **流式**：`onEvent` → 协议 notification（`session/update` / 自家 `witness/event`）。
- **插话**：`steering/followUp` → `session/prompt` 在运行时的分流（next-step / next-turn）。
- **取消**：`signal/requestAbort` → `session/cancel`。

### 2.3 需要补的能力（由 desktop 反向推动，但放在 core/server）

1. **会话列表/元数据 API**：`Session.listDetailed()` 已有，需要 `@Remote` 化。
2. **diff 查询 API**：`ShadowRepo` + `turn/checkpoint` 已有，需要结构化 `diff/list` / `diff/file`。
3. **能力视图快照**：MiniMax 式 lease——turn 开始时冻结工具 schema，避免 MCP/skills 热更新导致"模型看的工具"与"实际执行工具"不一致。
4. **审批二次校验**：审批返回时核对 `sessionId/turnId/callId/leaseId`，防止旧 turn 的审批写进新 turn。
5. **server 化启动入口**：新增 `src/server/*`，不改 `src/cli.ts` 行为；CLI 继续是默认 surface。

---

## 3. 产品定义

### 3.1 用户与场景

**用户**：你（开发者本人）+ 后期小团队。Windows 优先。日常场景：

- 在一个 repo 里开 2–4 个 agent 会话并行处理不同任务（worktree 隔离）。
- 观察流式输出与工具执行，必要时插话/取消/审批。
- 在右侧审阅 diff、给 plan/diff 行内批注，让 agent 继续修正。
- 关闭程序后能从 JSONL 恢复会话，继续任务或回放到某一步。

### 3.2 v1 功能边界

**P0（必须有）**

1. 本地桌面壳：无边框/系统托盘/单实例/原生通知/首启配置向导/自动更新（基础设施）。
2. 三栏工作台：左项目→会话树，中对话流+输入区，右 Diff/Plan/终端/预览 dock。
3. 会话管理：new、list、resume、rename、fork（可先 fork 到 turn 边界）、archive。
4. 流式对话：assistant text / reasoning（折叠摘要）/ tool cards（同类归组）/ waiting / usage / retry / failure。
5. 审批与权限：tool call 内 `Allow once / Deny once / Always`，输入框下权限策略选择器（Chat / Agent / Full Access 三档对应现有 read-only/workspace-write/danger-full-access）。
6. Diff 与工作区：turn checkpoint 间 diff、文件树、hunk accept/reject 展示、`/undo` 入口。
7. Plan/Artifact：Plan 卡片 + Proceed，plan 选中批注 → chip 回注；测试报告作为 artifact 展示。
8. 插话/排队：`next-step`（steer）与 `next-turn`（follow-up）在 UI 上有明确输入方式。

**P1（M2 做）**

- worktree 创建与会话绑定；并行会话 diff stats 与 waiting-on-you 状态。
- 历史回放：从 JSONL 按 seq 分页加载、时间线视图。
- 协议适配：ACP client 对接其他 agent（先只读/会话列表，后完整 prompt）。
- 预览面板：本地 HTML/web app 预览 + 截图（不做元素标注）。

**P2（明确不做）**

- 跨 harness 聚合（AionUI 模式）、Team Mode、automations/cron、手机远程、Design Mode 元素标注、插件市场、自定义主题、Tauri 重写、A2A、OS 沙箱。

### 3.3 差异化

"witness" 的核心是**可见证**：回放、审计、回滚。桌面端应把这条做成卖点：
- 每次 turn 都有 checkpoint 与 diff；
- 每个事件可在时间线里定位；
- 每个审批都有决策记录；
- `/undo` 是显性、安全、可解释的操作。

---

## 4. 架构设计

### 4.1 总体分层

```text
┌─────────────────────────────────────────────────────────┐
│ Electron 主进程（desktop host）                          │
│  - 单实例 / 托盘 / 原生通知 / 自绘标题栏                  │
│  - spawn & supervise witness --server 子进程             │
│  - 密钥与凭证只在主进程内存；env 注入子进程                │
│  - IPC: boot injection / ready / fatal / shutdown         │
└──────────────────────┬──────────────────────────────────┘
                       │ JSON-RPC over stdio (ACP + witness/*)
┌──────────────────────┴──────────────────────────────────┐
│ witness --server（Node/TS，stdio JSON-RPC server）        │
│  - ProtocolAdapter: ACP v1 基线 + witness 扩展方法        │
│  - SessionRegistry: 管理多个 AgentLoop/LiveSession        │
│  - 命令: session/new|resume|prompt|cancel|list|fork|diff   │
│  - 事件: session/update / approval / diff / usage          │
│  - 复用: Session / AgentLoop / ToolRuntime / ContextManager│
└──────────────────────┬──────────────────────────────────┘
                       │ 直接 import core（进程内）
┌──────────────────────┴──────────────────────────────────┐
│ witness core（纯库，无 UI/协议依赖）                       │
│  Session / AgentLoop / tools / approval / checkpoint / MCP │
└─────────────────────────────────────────────────────────┘
```

### 4.2 为什么 Electron + Web SPA，而不是 Tauri 或纯 Web

- 市场验证：DSH Desktop、Claude Desktop、Cursor、VS Code、Codex app 均为 Electron/Chromium 系；opencode 证明 Tauri 可行但 Windows/webview 差异需额外验证。
- 你的内核是 Node/TS，Electron 主进程天然可以直接 spawn 和管理 `witness --server`，无需 Rust IPC 转发。
- Web/桌面共用同一前端：DSH 桌面就是完整 Web 应用 + 薄 Host，不重写 UI。

### 4.3 协议选型

| 层 | 选择 | 理由 |
|---|---|---|
| 主协议 | ACP v1（v2 跟进） | 专为编辑器/桌面 ↔ coding agent；session/prompt/cancel/update/permission/diff/plan 都有语义；Zed/JetBrains/41 agents 生态；不重复造 client protocol。 |
| 自家扩展 | `witness/*` JSON-RPC 方法 | ACP 未覆盖：历史分页、fork、diff 查询、plan/artifact、checkpoint/undo、todos。用 `_meta` 与下划线前缀扩展，不破坏标准。 |
| 工具平面 | MCP（stdio + Streamable HTTP，双版本兼容） | 已有 MCP client；继续作为工具扩展，不参与 agent 对话控制。 |
| A2A | 暂缓 | 跨组织 agent 协作，桌面 v1 无需求。 |
| Codex 原生协议 | 不做独立主协议 | 已有 `codex-acp` 适配器；若需 `turn/diff/updated` 等超集，v2 再写 adapter。 |

**ACP v1 → v2 注意**：v2 中 `session/prompt` 响应只代表接受，完成走 `state_update`；更新是 upsert（按 ID 补齐/清空）；审批是 `session/request_permission`；请求重试需 `idempotencyKey`。第一版 server adapter 内部用自己事件模型，外层同时暴露 v1/v2 视图。

### 4.4 关键协议映射（现有 StreamEvent → ACP）

| 现有 `StreamEvent` | ACP / witness 扩展 |
|---|---|
| `agent_start` / `turn_start` | `session/update` state_update（running） |
| `text_delta` | `session/update` agent_message_chunk（append） |
| `reasoning_delta` | `session/update` thought_chunk（折叠摘要由 UI reducer 处理） |
| `tool_start` / `tool_end` | `session/update` tool_call（upsert by callId） |
| `approval_request` | `session/request_permission`（server request，阻塞） |
| `usage` | `session/update` usage / `witness/usage` |
| `retry` / `waiting` / `notice` | `session/update` plan / `witness/status` |
| `files_created` / checkpoint | `witness/diff/updated` + `session/update` plan |
| `turn_end` / `agent_end` | `state_update`（completed/aborted/error）+ `witness/turn/end` |

### 4.5 前端状态模型：ConversationNode reducer

不要 `switch(event.type) → setState` 一把梭。照 DSH ConversationNodeDefinition 做轻量版：

```ts
type NodeKind = "user" | "assistant" | "reasoning" | "tool" | "approval" | "diff" | "plan" | "status";
interface ConversationNode {
  key: string;        // stable: `${turnId}:${kind}:${id}`
  kind: NodeKind;
  turnId?: string;
  anchorSeq?: number;
  status: "streaming" | "completed" | "error" | "waiting";
  data: unknown;
}
function reduce(nodes: ConversationNode[], ev: ProtocolEvent): ConversationNode[];
```

约束：
- `text_delta` 更新最后一个 assistant node 的 data，不新建节点；
- `tool_start/tool_end` 按 `callId` upsert 同一张卡片；
- `approval_request` 创建 waiting 卡片，决策后更新而非删除；
- 历史加载（seq 分页）与实时 append 走同一个 reducer；
- 高频 delta 用 `animation-frame` 批量发布，结构变化用 `immediate`。

### 4.6 后端：多个 LiveSession 与并发

- `witness --server` 维护 `Map<sessionId, LiveSession>`。
- 每个 LiveSession 持有自己的 `Session`、`AgentLoop`、`AbortController`、队列（steering/followUp）。
- 同时活跃 turn 上限默认 4（可配）；每个 turn 开始时：
  1. 冻结能力视图（tools schema + permission mode + provider/model snapshot）；
  2. 记录 leaseId；
  3. 审批回调和 tool result 写入前二次校验 `sessionId/turnId/leaseId/signal`。
- 多窗口/多客户端：第一个连接拿到 session 的写租约；其他连接只读跟随；审批请求路由给持有租约的窗口（借鉴 crush）。

### 4.7 Diff / Plan / Artifact

- **Diff 数据源**：`ShadowRepo` 的 commit hash + `git diff --no-index` / `git diff <from> <to>`，生成 `{path,status,hunks[]}`；`witness/diff/list` 与 `witness/diff/file` 返回。
- **Plan**：模型输出中的结构化 plan（可先用 Markdown fenced block 约定）→ `witness/plan` artifact；右侧 dock 展示，选中文本批注 → 作为 `inbox/splice` 回注下一轮。
- **Artifact**：测试输出、token 用量、文件变更汇总、截图作为只读卡片；不做录屏。
- **Undo**：`witness/session/undo` → 复用 `undoLastTurn`；UI 必须二次确认并展示将回滚的文件数/事件数。

### 4.8 安全与权限

- 凭证只存在 Electron 主进程内存，通过 env 注入 server 子进程；渲染进程永远拿不到 API Key。
- ACP `session/request_permission` 不带工具参数；witness 扩展可在同一请求里附**脱敏后的** command/path 摘要（由你在 UI 选择是否展示）。
- 权限三档映射：`Chat = read-only`、`Agent = workspace-write`、`Full Access = danger-full-access`；输入框下方常驻 selector。
- 审批 UI 三选：`Allow once / Deny once / Always`（Always 最多绑定 session，不持久化到磁盘，沿用现有 `accept_session`）。
- 审批浮层避免遮挡（Claude Code desktop 有过 overlay bug）；status bar 常驻显示 waiting-on-you 数量。

---

## 5. 开发路线与里程碑

> 假设每月 ~40 小时有效编码；M1 是"能用"的最低线。每个里程碑都有可验收 demo。

### M0：协议骨架（第 1 周）

**目标**：`witness --server` 能被独立客户端驱动完成一次对话。

- 新建 `src/server/`：
  - `protocol.ts`：JSONL framing、消息类型（request/response/notification/server request）、id 复用与超时。
  - `acp-adapter.ts`：`initialize`、`session/new`、`session/prompt`、`session/cancel`、`session/update`、`session/request_permission`。
  - `witness-ext.ts`：`witness/session/list`、`witness/session/resume`、`witness/diff/list`、`witness/plan`。
  - `live-session.ts`：把 `RunInput` 接到 adapter；多个 `LiveSession` 管理。
  - `capability-lease.ts`：turn 开始时冻结工具 schema/权限。
- 新增 `src/index.ts` 导出 core 公共 API。
- 测试：mock adapter 的 vitest 断言事件序列；一个 Node 脚本走完 `initialize → session/new → prompt → text_delta → approval → completed`。

**验收**：不用 TUI，仅用脚本能与 server 对话、审批、拿到 JSONL 事件。

### M1：桌面 v0.1 可用（第 2–5 周）

**目标**：Windows 上一个可安装/可运行的 Electron app，三栏界面，能完成一个真实编码任务。

- Electron 主进程：
  - spawn/supervise `witness --server`，windowsHide，进程树 kill（`taskkill /T`）。
  - 单实例、托盘、通知、自绘标题栏；主进程内存密钥。
  - IPC bridge：`window.witness.invoke/subscribe`。
- Web SPA（React + Vite + TS）：
  - 左：项目→会话树（状态点、diff stats）。
  - 中：ConversationNode reducer + 工具卡/思考折叠 + 输入区三开关。
  - 右：Diff 面板（文件列表 + hunk）+ 终端占位。
  - 审批三选卡。
  - 首启配置向导（复用现有 provider/config 流程）。
- 后端补：`witness/diff/list`、`witness/session/list`、`witness/session/resume`、`witness/plan`。
- Modern Web Guidance：写前端前按全局指令检索 `<dialog>`、popover、anchor positioning、dark mode、responsive layout、accessibility 指南。

**验收**：真实任务 30 轮不崩；中途取消后 `--resume` 等价恢复；审批反馈能改变模型行为；右侧 diff 与 shadow-git 一致。

### M2：工作台完善（第 6–9 周）

**目标**：从"能聊"变成"日常愿意用"。

- 多会话并行 + worktree：new session 可绑定 git worktree；左栏显示 waiting-on-you 与 diff stats。
- 历史回放：会话事件按 seq 分页加载；时间线/事件 inspector（可折叠 tool call/approval/decision）。
- Plan/Artifact：plan 卡片 + 行内批注 chip + Proceed；测试结果/usage 作为 artifact。
- Steer / follow-up：运行中发送区分"下一步执行"与"本轮结束后执行"。
- 预览面板：本地 HTML/web app 预览 + 截图（不做元素标注）。
- 自动更新基础：electron-builder + NSIS + 更新检查（先内部渠道）。

**验收**：两个并行 worktree 会话不互相污染；关闭重开能恢复视图；回放能定位到某次审批和 diff。

### M3：发布与协议扩展（第 10–12 周）

**目标**：可分发、可接入生态。

- ACP v2 并行支持（v1 保持）；ACP registry 准备。
- MCP 2026-07-28 兼容层评估（现有 client 已支持旧版）。
- 安装包签名/更新通道/崩溃日志（本地文件，不上传）。
- 性能：长会话虚拟列表、diff 增量渲染、IPC 背压。
- 文档：README 30 秒 demo、快捷键表、架构图、故障排查。

**验收**：另一台 Windows 机器 5 分钟安装并完成真实任务；`witness --server` 可被第三方 ACP client 启动。

---

## 6. 关键实现清单（按文件/模块）

### 6.1 后端新增

```text
src/
  index.ts                       # core 公共 API 导出
  server/
    main.ts                      # witness --server 入口
    protocol.ts                  # JSONL framing / message shapes
    acp-adapter.ts               # ACP v1/v2 client-facing methods
    witness-ext.ts               # 私有扩展方法
    live-session.ts              # Session + AgentLoop + queues 生命周期
    approval-bridge.ts           # askApproval ↔ protocol request
    diff-service.ts              # shadow-git → structured diff
    capability-lease.ts          # turn 能力快照 + 二次校验
    types.ts
  core/diff.ts                   # 结构化 diff 生成（可放 server 内）
```

### 6.2 桌面新增（建议独立 workspace package，先同仓）

```text
apps/desktop/
  package.json                   # electron + electron-builder
  electron/main.ts               # host: spawn server / IPC / tray / updater
  electron/preload.ts            # contextBridge: invoke/subscribe
  electron/ipc.ts
  web/
    index.html
    src/main.tsx
    src/app/App.tsx              # 三栏布局
    src/state/conversation.ts    # ConversationNode reducer
    src/state/session-store.ts   # session list / active session
    src/components/SessionTree.tsx
    src/components/Conversation.tsx
    src/components/ToolCard.tsx
    src/components/ApprovalCard.tsx
    src/components/DiffPanel.tsx
    src/components/PlanPanel.tsx
    src/components/Composer.tsx
    src/protocol/client.ts       # JSON-RPC client over IPC
    src/styles.css
```

### 6.3 现有代码改动

- `src/cli.ts`：新增 `--server` 分支（尽量薄，不把 TUI 逻辑搬进 server）。
- `src/core/loop.ts`：必要时把 `capability snapshot` 做成可注入回调（默认无操作）。
- `src/core/checkpoint.ts`：暴露按 turn 查询 diff 的纯函数。
- `package.json`：新增 `exports`（core 库入口）、`bin.witness-server` 或 `witness --server`。

---

## 7. 测试策略

| 层 | 工具 | 重点 |
|---|---|---|
| Core | vitest（已有） | session replay、投影、工具锁、压缩不变量不变。 |
| Server | vitest + mock LLM | 断言 JSON-RPC 事件序列：`initialize → session/new → prompt → delta/tool/approval → completed`；审批取消/迟到响应；多个 LiveSession 并发。 |
| Protocol | JSON Schema / Zod 双向断言 | 方法名/事件 payload 与 TS 类型同步；ACP v1/v2 fixture。 |
| UI reducer | vitest | 历史 append 与实时流产生相同 nodes；`text_delta` 合并；`tool_start/end` upsert；approval waiting→decided。 |
| E2E | Playwright + Electron / 或 web-only dev server | 三栏布局、审批卡、diff 面板、恢复会话。 |
| 手动验收 | 真实任务 | 30 轮不崩；cancel/resume；审批反馈改变行为；undo 与磁盘一致。 |

---

## 8. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 过早做 ACP v2 / 多协议 | 协议适配吃掉一半工期 | M0 只做 v1 基线 + 自家扩展；v2 在 M3；A2A 永不（v1 阶段）。 |
| UI 状态全量重发导致长会话卡顿 | 体验崩 | ConversationNode reducer + 增量 upsert；虚拟列表；delta 动画帧节流。 |
| Electron 包体/签名/SmartScreen | 分发受阻 | 先内部渠道 + 自签说明；签名证书作为发布前置条件；不上架商店。 |
| API Key 泄露到 renderer | 安全事故 | 主进程内存持有；仅 env 注入子进程；renderer 只拿 capability token。 |
| 审批回调污染新 turn | 数据错误 | leaseId + sessionId/turnId/callId 二次校验；旧回调丢弃。 |
| Diff/undo 与磁盘不一致 | 数据丢失 | 所有 diff 基于 shadow-git；undo 前预览影响范围且二次确认。 |
| 多会话并发写同 workspace | 文件覆盖 | v1 强制 worktree 隔离；同一 workspace 只允许一个写会话。 |
| 前端写法过时/重型库 | 维护成本 | 按全局指令先检索 Modern Web Guidance，优先原生 dialog/popover/anchor positioning，少标签少说明。 |

---

## 9. 市场资料来源（节选）

### 协议
- ACP 官方：https://agentclientprotocol.com/protocol/v2/overview · https://agentclientprotocol.com/protocol/v2/transports · https://agentclientprotocol.com/protocol/v2/migration
- ACP 采用表：https://agentrq.com/blog/which-coding-agents-support-acp-agent-client-protocol · Registry: https://github.com/agentclientprotocol/registry
- MCP 2026-07-28 changelog：https://modelcontextprotocol.io/specification/2026-07-28/changelog.md
- Codex app-server：https://openai.com/index/unlocking-the-codex-harness/ · https://raw.githubusercontent.com/openai/codex/8fe5066bcc85f625a1fe161027f7365b8bb11f88/codex-rs/app-server/README.md
- DSH SDK：https://pypi.org/pypi/deepseek-harness-sdk/json · https://registry.npmjs.org/@deepseek-ai/dsh-sdk-protocol/latest

### 架构与产品
- DSH Architecture：https://deepseek-harness.github.io/deepseek-harness/reference/index.md · Conversation：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/conversation.md
- MiniMax harness 技术博客：https://code.minimax.cn/docs/techblog/minimax-code-harness
- Codex App 介绍：https://openai.com/index/introducing-the-codex-app/
- Antigravity 2.0：https://antigravity.google/blog/introducing-google-antigravity-2/ · Artifacts：https://antigravity.google/docs/artifacts/
- Cursor 3 changelog：https://cursor.com/zh-Hant/changelog/3-0
- opencode desktop：https://opencode.ai/desktop
- Zed agent panel / permissions：https://zed.dev/docs/ai/agent-panel.md · https://zed.dev/docs/ai/tool-permissions.md
- VS Code agents：https://code.visualstudio.com/docs/agents/overview.md
- AionUI README：https://github.com/iOfficeAI/AionUi

---

## 10. 下一步（本周就可以做）

1. **建 `src/server/` 骨架**：`protocol.ts` + `acp-adapter.ts` 的 initialize/session/new/prompt 三方法。
2. **写一个 Node 脚本**验证 `witness --server` 能驱动 `AgentLoop.run()` 一次对话。
3. **用 `web_guidance_search`** 检索 `dialog / popover / dark mode toggle / responsive three column layout / accessibility` 指南，建立前端样式基线。
4. **搭 `apps/desktop/` Electron + Vite 最小壳**：只显示一个文本框 + 事件列表，证明 IPC → server → event 链路。
5. **记录 ADR**：`docs/design/0040-witness-desktop-architecture.md`（本文即输入）。

> 记住：桌面客户端的价值不在"把 CLI 画成网页"，而在**让 agent 的工作可观察、可打断、可审阅、可回滚**。这四件事做到了，壳子就成立。
