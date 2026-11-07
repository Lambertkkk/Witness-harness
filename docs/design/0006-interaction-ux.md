# ADR 0006：交互 UX（/think、审批范围、Ctrl+C、思维链展开）

> 状态：**已确认**（2026-11-07 与用户逐题讨论，4 题均选推荐项）
> 承接 ADR 0001/0002（D12 曾承诺"可按键展开"但未兑现）/0005。原则不变：影响使用效果的决策先问用户。

## 用户决策

| # | 决策 | 选定 | 影响体感 |
|---|---|---|---|
| D20 | 交互中切换 thinking | **`/think` 斜杠命令**（`on`/`off`/空=看状态），即时生效 | 简单任务不必等思维链，不用重启 |
| D21 | 审批粒度 | **加 `a` = 本会话允许该命令**（按命令签名记住） | 长任务里 `npm install` 不用反复点 |
| D22 | Ctrl+C | **一次中断当前运行并保留会话；连按两次或 Ctrl+D 退出** | 想中断时不会误关程序、丢会话 |
| D23 | 思维链展开 | **Ctrl+R 展开/收起最近一段思维链** | 兑现 ADR 0002 承诺，不用去翻 .jsonl |

## 由决策推导的实现约束

### D20 `/think`
- 命令形式：`/think`（显示当前状态）、`/think on`、`/think off`。
- 只改**当前进程**的 `cfg.thinking`；`AgentLoop`/`DeepSeekAdapter` 每次请求读它，故下一轮生效。
- 不写回 `.env`、不改 session 日志已有事件；`request/header` 后续事件反映新值。
- 关闭时不再产生 `reasoning_delta`，TUI 不再显示"思考中"。
- 与已有 `/new`、`/exit`、`/quit` 并列，未知命令给出提示。

### D21 `a` = 本会话允许该命令
- 审批提示改为 `[y]允许 / [a]本会话允许该命令 / [n]拒绝 / [c]取消`。
- `ApprovalDecision` 新增 `'accept_session'`。
- CLI 维护一个 `Set<string>`（命令签名 = `name + '\0' + reason`，reason 含完整 command），
  命中则直接 `'accept'` 且**不再弹提示**。
- 记忆仅存活于当前进程（内存），不持久化、不跨 `--resume`。
- **不越过**：路径越界拒绝、`read-only` 模式、shell 组合检测。这些在 `classifyCommand` 之前/之内，
  审批记忆只作用于"已判定为 ask 的"分支。
- 日志仍记 `approval/request` + `approval/decision`（decision 记 `accept_session` 或 `accept`）。
- headless（`--json`/`--print`）继续 fail-closed 全部 `decline`（ADR 0001 不变）。

### D22 Ctrl+C
- 交互模式全程注册**一个** SIGINT handler：
  - 有运行中的 controller → `abort()`，保留会话，提示「已中断（再按一次 Ctrl+C 退出）」，并记录时间戳。
  - 距上次中断 < 2 秒且空闲 → 退出。
  - 空闲且超时 → 只中断/无操作，提示可用 `/exit` 或 Ctrl+D 退出。
- 提示文字同步改准确：「Ctrl+C 中断当前运行（连按两次退出），Ctrl+D / /exit 退出」。
- 修掉当前 bug：空闲时没有 SIGINT handler，readline 默认可能直接 `rl.close()` 导致误退。

### D23 Ctrl+R 展开
- 用 readline 的 `keypress` 事件监听 `ctrl+r`。
- 折叠状态下，Renderer 缓存最近一段完整 `reasoning_content`；按 Ctrl+R 切换展开/收起并**重绘**。
- 展开时以 dim 显示完整思维链；收起时回到 `… 思考中 (N 字)`。
- 完整内容始终写入 JSONL 与 `--json`（D4 不变），Ctrl+R 只影响交互 TUI 显示。
- `HARNESS_FOLD_REASONING=off` 时思维链本来就全打出来，Ctrl+R 无操作（提示"当前为全展开模式"）。

### 必须同时修的纯 bug（不涉及语义）
- `askInteractive()` 每次 `createInterface({input, output})`，与外层交互 readline **抢同一个 stdin** →
  审批输入可能丢失。改为复用同一个 readline 实例（通过参数注入）。

## 验证（2026-11-07）

- `pnpm test` **43/43**、`tsc --noEmit`、`pnpm run build` 全绿。
- 新增 `test/interactive.test.ts`（5 个）：启动提示准确性、`/think` 三种形式 + 非法参数、
  未知斜杠命令提示、`/new`、**审批 `a` 只弹一次且第二次自动放行**（用 paced stdin 避免
  readline 把答案提前派发；mock server 连续返回同一条敏感 bash 调用两次）。
- 新增 `src/core/interrupt.ts` 把 Ctrl+C 策略抽成纯函数，`test/core.test.ts` 里 4 个单测覆盖
  abort / hint / 2 秒内二次退出 / 超时后重新变 hint。
- 真实 API 冒烟：DeepSeek `--print`、LongCat `--json`（含 `reasoning_delta`）均正常。

### 诚实说明：Ctrl+C 未做真实 PTY 验证
本环境无法方便地提供伪终端；`Start-Process` + 重定向 stdin 会让 readline 立即读到 EOF 而退出，
属于测试脚手架限制而非 CLI 行为。**已验证的是策略逻辑（纯函数单测）与启动提示文字**，
真实按键行为请在终端里 `pnpm dev` 自行确认。同理，Ctrl+R 的展开重绘也只验证了代码路径与
折叠状态机，未做按键级自动化。

### 修掉的纯 bug
- `askInteractive()` 原先每次 `createInterface({input, output})`，与外层交互 readline 抢同一 stdin，
  审批输入可能丢失 → 改为复用共享的 `state.rl`。
- `/new` 原先递归调用 `interactive()` 并 `rl.close()`，会重复注册 SIGINT / keypress handler →
  改为原地换 session、不重建 readline。

## 未改变的决策

D1~D19 全部保持不变（`max_tokens` 仍不设、provider 切换、权限三态、结果裁剪、
事件溯源、双 inbox、死循环检测等）。

## 仍待讨论（不擅自定）

`--json` 字段版本 / `AGENTS.md` 多文件合并 / resume 的 CLI 形态 / 压缩后重注入内容 /
MCP / ACP / Web / 跨会话记忆 / 插件系统。
