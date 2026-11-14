# ADR 0014：失败处理与 TUI 流畅度

> 状态：**已确认并实现**（2026-11-14 与用户讨论）
> 触发：用户要求「运行失败或卡住要有失败处理和提醒」+「优化 TUI 每一行弹出时的流畅度」。
> 原则：影响使用效果的决策先问用户。

## 问题（动手前核实的现状）

1. **真卡死**：`DeepSeekAdapter.streamOnce` 用 `for await (const chunk of stream)`，
   **没有任何空闲超时**。网络挂住时永远等待，整个 TUI 冻结，用户只能 Ctrl+C。
2. **失败提示无用**：TUI 只打一行 `[出错，详见上方]`，不说是什么错、该怎么办。
3. **重试期间静默**：`stream()` 的 3 次指数退避（最长 8s）完全无反馈，界面像死了。
4. **流式不流畅**：`text_delta` 只在收到 `\n` 时 flush。模型输出长段落（尤其中文
   少用换行）时，界面长时间空白，然后一次性喷出一大段。
5. **心跳粗糙**：思考指示用 `\r` + 硬编码 15 个空格擦除，长文本时残影。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D43 | 卡住判定 | **空闲超时后自动中断 + 提示**（N 秒无 chunk 即 abort，不无限等） |
| D44 | 失败提醒 | **分类提示 + 可操作建议**（区分网络/鉴权/限流/工具，给出重试/换模型/检查 key 等） |
| D45 | 流畅度重点 | **流式逐行刷新**（按标点/宽度及时 flush，不等换行） |

## 实现

### 1. 空闲看门狗（`src/llm/stream-watchdog.ts`）

`withIdleTimeout(source, idleMs, onIdle)`：每轮 `next()` 与一个可重置定时器 `Promise.race`。
超时抛 `StreamIdleTimeoutError`。

- 接入 `streamOnce`：同时引入内部 `AbortController` 与调用方 signal 合并——
  超时要**真正断开连接**，不只是报错（否则 `for await` 仍挂着）。
- **空闲超时不重试**：`stream()` 捕获到 `StreamIdleTimeoutError` 直接抛出。
  否则 60s × 4 次 = 4 分钟等待，比卡死更难受。
- 可配置：`HARNESS_STREAM_IDLE_TIMEOUT_MS`，默认 60s。

### 2. 失败分类（`src/core/failure.ts`）

`classifyFailure(err) -> { kind, message, advice }`，覆盖
`auth / rate-limit / network / hang / overloaded / bad-request / aborted / unknown`，
每类都给**具体可执行建议**（检查 .env key / `/model` 换 provider / `/undo` 回滚 / 重试）。
新 `StreamEvent.failure` 承载它；`--print` 走 stderr，不污染纯文本答案。

### 3. 重试可见（`StreamEvent.retry`）

`DeepSeekAdapter.onRetry` 回调接到 loop 的 emit，TUI 显示
`↻ 请求失败（HTTP 503），2.0s 后重试 1/3`。退避不再静默。

### 4. `/retry` — 失败后一键重试（D44 跟进）

失败时 TUI 除打印分类+建议外，额外提示 `· 输入 /retry 用相同指令重试`；
`/retry` 用**完全相同**的 prompt 重跑。

**关键正确性**：不能重复插入 `item/user`，否则模型会看到两次同样的问题。
实现为 `RunInput.resumeLastUserTurn`：为 true 时该 turn **只写 `turn/start`，
不再追加 `item/user`**（话题已在失败那次写进日志），后续 turn 恢复正常追加。

**与自动重试的分层**（实测厘清）：
- **自动重试**（adapter 内部，3 次指数退避）：处理 429/5xx 等**瞬时**故障。
  503 常被这一层直接消化，用户甚至看不到失败——这是期望行为。
- **手动 `/retry`**：只在自动重试**耗尽**（或 401 这类**不可重试**错误）后出现。

失败记录 `state.lastFailure` 只在成功完成时清空，所以连续 `/retry` 始终可用。

### 5. 心跳（`StreamEvent.waiting`）
`runTurn` 内 2s 间隔发 `waiting`（phase: stream/tool，带已等待秒数）。
TUI 用 `\r\x1b[2K` **单行原地重绘**，不写换行 → 不刷屏。
任何实质输出前 `clearHeartbeat()`，杜绝残影。

### 6. 流式逐行刷新

`findFlushPoint(buf, cols)`（`src/tools/text.ts`，CJK 宽度感知）：
优先换行，其次句读/逗号/空格，超出宽度预算则硬切。

- 宽度预算取**半屏**（`max(24, (cols-8)/2)`）：中文句子标点稀疏且双宽，
  预算给满会一屏才切一次，仍然像「憋一段」。
- 只 flush 到缓冲区末尾，未完成的半句继续累积。

### 不改变

- 事件日志 schema 只**新增**事件类型（`retry`/`waiting`/`failure`），不改既有。
- `--json` 自动包含新事件（便于审计/回放）；`--print` 的 stdout 仍是纯答案。
- `/undo`、插话、PTC、压缩、记忆、环境安全全部保留。

## 测试与实测

- `reliability.test.ts`（10 条）：失败分类 8 类 + 每条 advice 非空；
  看门狗正常/超时/慢而不断三种情形；flush 断点与硬切。
- **重试正确性**：`resumeLastUserTurn` 不重复插入 `item/user`——
  单测断言日志里 user 消息数不变、模型侧问题只有 1 份。
- 交互：401 失败 → 显示 `/retry` 提示 → `/retry` → 成功（mock 首次失败后成功）；
  无失败时 `/retry` 是友好 no-op。
- **真实端到端**（mock server，非单测）：
  - 401 → `kind=auth`，`--print` stderr 打出可操作建议。
  - 只发 1 个 chunk 后静默 → **4.9s 内自动中断**（配置 1.5s 空闲超时），
    `kind=hang`，给出「重试 / 换模型 / /undo」建议。**验证前会永久挂住**。
  - 长中文段落（无换行）分 3 字/15ms 流入 → 输出增长采样点 18 个，文本早期即渐进到达。
  - **`/retry` 全链路**：401 失败 → `· 输入 /retry 用相同指令重试` → `/retry` →
    成功返回；**服务端确认重试请求里该问题只出现 1 次**（无重复 user 消息）。

108/108 测试通过（新增 13 条）。

## 仍待讨论（不擅自定）

- 空闲超时默认值（当前 60s）是否偏长/偏短；是否按 phase 区分（思考期 vs 工具期）。
- 是否在 `failure` 后提供**一键重试**入口（当前提示手动重输入）。
- `displayWidth` 在 `tools/text.ts` 与 `tools/markdown.ts` 各有一份（行为一致，未合并）。
- 是否把 `waiting` 心跳用于 `--print`（当前只给交互 TUI，避免污染管道输出）。
