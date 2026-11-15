# ADR 0015：只读探索子 Agent（Context Rot 治理）

> 状态：**已确认并实现**（2026-11-15 与用户讨论）
> 触发：用户指出「宽泛排查任务让主 Agent 在主上下文里大量 Glob/Grep/Read，
> 迅速撑大上下文、诱发提早压缩和注意力涣散」（Context Rot）。
> 参考：Claude Code 的 Task 子 Agent —— 隔离上下文，只回一条结构化摘要。
> 原则：影响使用效果的决策先问用户。

## 问题

单 Loop 架构下，任务是「在整个仓库里找出为什么某个请求会被 403」时，主 Agent
必须在**自己的上下文**里翻阅几十上百个文件。后果：

1. 大量无关文件内容挤占工作记忆（Lost in the Middle）；
2. 触发过早压缩（`surface/replace` 遮蔽），丢掉真正有用的历史；
3. 每次后续请求都带着这些噪音，token 成本线性上升。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D46 | 子 Agent 能力 | **只读 + bash 只读命令**（物理剥夺写工具；可查 git log/diff 等） |
| D47 | 返回内容 | **结构化摘要**（结论 / 证据(文件:行) / 建议下一步，限长） |
| D48 | 可见性 | **一行进度 + 可展开**（TUI 单行原地刷新，Ctrl+R 看完整报告） |

## 实现

### 工具集物理隔离（`buildExploreTools`）

子 Agent 只拿到：`read_file` / `glob` / `grep` / `list_dir` + **只读 bash**。

- 写工具（`write_file` / `edit_file`）、`run_script`、`todo_write` **根本不注册**，
  不是「检查后拒绝」，而是**物理上不存在**。
- `bash` 由 `buildBashTool(cfg, { readOnly: true })` 构造：
  只放行 `READ_ONLY` 白名单命中的命令，其余**直接拒绝且不走审批**
  （子 Agent 没有用户可问）。这与主 Agent 的「敏感命令弹确认」语义不同。

### 独立上下文（`runExploreSubagent`）

- 子 Agent 用 `Session.create(cfg)` 建**独立 JSONL**，与主会话完全分离。
- 子 loop 用 `new AgentLoop(..., { allowSubagent: false })` →
  **子 Agent 没有 `explore` 工具**，从结构上杜绝递归套娃。
- 跑完后只取子会话最后一条 assistant 文本，`parseReport()` 解析成
  `{answer, evidence, nextSteps}`，`formatReportForParent()` 渲染成
  一条 **≤4000 字符**的 tool result 返回主 Agent。
  **子会话上下文至此完全丢弃**（文件保留供审计）。

### 结构化摘要契约

子 Agent 的系统提示强制四段输出（结论/证据/建议下一步/已读文件数）。
`parseReport()` 容错：模型没照格式写时，把原文前 1200 字作为 `answer`，
不静默丢弃。

### 超时与 TUI

- **超时**：`explore` 不走普通工具的 300s 超时（子 Agent 要跑多步），
  改为 `max(toolTimeoutMs, 10min)`；内层每次工具调用仍各自受 300s 约束。
- **进度**：`subagent_progress` 事件 → TUI 单行原地刷新
  `⠙ 子 Agent 探索中… <目标> · 读 N 次 / M 步`。
- **完成**：`subagent_done` → 一行 `✓ explore 读 N 次 / M 步`；
  完整摘要存起来，**Ctrl+R** 展开查看（不默认刷屏）。
- `--json` 自动包含这两个事件，便于审计。

### 不改变

- 事件日志 schema 只**新增**两个 UI 事件类型。
- 主 Agent 的工具集 = 原 `buildTools`（11/9）+ `explore`，即 12/10。
  子 Agent 用 `buildExploreTools`（5 个），两者互不影响。
- 压缩、`/undo`、插话、PTC、记忆、环境安全全部保留。

## 测试与实测

- 单测（`subagent.test.ts`，6 条）：
  - 子 Agent 工具集**绝不包含** write/edit/run_script/todo；
  - 只读 bash 拒绝 `rm -rf` 且**不弹审批**（`asked === false`）；
  - 只读 bash 仍能跑真只读命令；
  - `parseReport` 正确切出结论/证据/下一步，格式不符时优雅回退。
- **真实端到端**（mock 模型 + 12 个 30 行文件）：
  - 子 Agent 发 4 次请求、读了多个含 `FILLER LINE` 的大文件；
  - 主 Agent 收到的 tool result 仅 **304 字符**，
    **确认不含任何文件内容**（`contaminated: false`）；
  - 主 Agent 首次请求上下文仅 4,013 字符；
  - TUI 收到 `subagent_progress` → `subagent_done`。

114/114 测试通过（新增 6 条）。

## 踩坑记录

- **Windows 无 `cat`/`ls`/`grep`**：只读白名单按 Unix 习惯写成 `cat|ls|grep`，
  但在 `cmd.exe` 下这些命令根本不存在，子 Agent 会撞 `'cat' is not recognized`。
  这不是权限 bug 而是环境差异。测试已改为跨平台命令（`type` on Windows）。
  真正的解法是**子 Agent 优先用 read_file/grep 工具**（不依赖 shell），
  bash 仅作补充——提示词里已写明。

## 仍待讨论（不擅自定）

- `worker` 型子 Agent（可写、锁定目录边界）—— 本次只做只读探索型。
- 多个 explore 并发（当前 `parallel: false`，避免 TUI 进度行互相覆盖）。
- 子 Agent 步数上限（当前 24 步提示词约定，未硬性中断）。
- 子会话清理策略（现在只增不删，与 session 清理共用 `/cleanup`）。
