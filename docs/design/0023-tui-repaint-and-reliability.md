# ADR 0023：TUI 重绘几何与长任务可靠性

> 状态：**已确认并实现**（2026-11-16）
> 触发：用户报告四个问题——「向上翻之前的聊天信息一直在循环显示」「模型的上下文显示不准」
> 「长时间运行没有运行时间显示」「witness 经常长任务会被打断，经常运行到一半就没下文，
> 然后前端的 TUI 你做全量测试，可以使用 longcat 直接测」。
> 承接 [ADR 0014](0014-failure-and-fluidity.md)（D43–D45、心跳）/
> [ADR 0018](0018-swiss-minimal-tui.md)（零闪烁重绘、异常安全）。
> 事件日志契约只增不改（新增 `usage` 事件、`turn_start.prompt` 可选字段）。

## 问题

真实会话日志（`.harness/sessions/`）与逐字节探针把「运行到一半就没下文」定位到四个
互相独立的根因：

1. **重绘几何漂移**（循环显示）：`paint()` 数的是**逻辑行**而非**终端行**——一行折行就
   让 `\x1b[NA` 少上移，旧帧留在屏上变成重复；readline 的 `❯ ` 回显行从不计入，
   每帧再往下漂一行；帧尾多写一个 `\n`，光标永远不在输入行上。翻旧消息时看到的就是
   一屏屏漂移累积出来的重复聊天。
2. **请求挂死无看门狗**：`await client.chat.completions.create(...)`（连接+响应头阶段）
   在空闲看门狗**之外**。服务端接受连接但不回话时，日志停在 `request/header` 然后
   永久沉默（会话 `4a5ebdaa` 的现场）。
3. **步数预算静默终止**：单轮 `MAX_STEPS = 100` 用完直接 `turn/end reason:"budget"`
   收场，TUI 无任何解释（会话 `f12ac00e` 的现场）。用户只能手动输入「继续」。
4. **上下文显示用估算值**：`estimateTokens()`（字符数 ÷ 2.5）从不看 API 返回的真实
   `prompt_tokens`；`ViewState.contextWindow` 还硬编码 200k。

另有两个隐性打断源：Node 对游离 promise 拒绝默认**硬崩**（无任何 TUI 提示）；
`waiting` 心跳按「阶段开始」计时，稳定出流时也会闪误导性的等待行。

## 决策

| # | 决策 | 选定 |
|---|---|---|
| D75 | 输入行归属 | **painter 全权拥有输入行**；readline 输出到独立 sink（`Writable` + `columns/rows/isTTY`），其回显/光标数学永不参与重绘 |
| D76 | 行数口径 | 一律按**终端行**计（ANSI 感知 `wrap()` 折行后计数），`\x1b[NA` 上移量逐帧精确 |
| D77 | 长转录 | 环区**永远不超屏**：超出预算的最老行提交为 scrollback（`flushed` 单调递增），滚动向上每行只出现一次 |
| D78 | 转录生命周期 | 转录为「已提交前缀 + 实时尾部」；`turn_end`/`agent_end`/`turn_start` 处 `flushTurn()` 落盘，`tailOffset` 防止同一轮被二次画进尾部 |
| D79 | 请求看门狗 | **连接+响应头阶段纳入同一空闲超时**（`streamIdleTimeoutMs`），超时抛 `StreamIdleTimeoutError`（→ `hang` 分类提示），不重试（ADR 0014 既定） |
| D80 | 步数预算 | 预算是护栏不是判决：超限后**自动以「继续」续跑**最多 5 次（每次可见 notice），之后显式停止并提示手动继续；**循环检测器叫停的不自动续跑** |
| D81 | 上下文显示 | 新增 `usage` 事件透传 API `prompt_tokens`，表头/`/status` 优先用它，估算值只作回退；`contextWindow` 缺省 0 时不编造分母 |
| D82 | 运行计时 | 表头在运行中显示 `· 3m12s`（`startedAt`），运行中工具行显示**活计时**；停表即隐 |
| D83 | 等待心跳 | `waiting` 按**静默时长**计（任何 chunk/工具事件归零），≥3s 才渲染一行 `· waiting · model · 7s`，事件一到即隐 |
| D84 | 游离拒绝 | `unhandledRejection` **可见输出并继续运行**（长任务不因旁路 promise 静默死亡）；`uncaughtException` 仍恢复终端后崩溃 |
| D85 | 降级路径 | 管道/测试（非 TTY）保持原有整帧追加输出，行为零变化；`HARNESS_TTY=1` 可在管道上强制走 painter 路径做端到端回归 |
| D86 | 终端守卫 | `installTerminalGuards` 接入 interactive（`handleSignals:false`），SIGINT 策略仍归 `handleSigint`（中断优先、双击退出）；raw 模式 Ctrl+C 走 readline `SIGINT` |

## 实现

- **`src/ui/paint.ts`（新）**：纯函数 `drawRegion()` —— 输入（转录、上/下沿 chrome、
  输入行、光标列）输出（ANSI 字节 + 下一帧状态）。上移量 = 实际画出的行数；
  帧尾不再写 `\n`，光标以 `\r` + `\x1b[<n>C` 精确落回输入行。可单测（无需终端）。
- **`src/cli.ts`**：`tuiBuf`（跨 run 存活的重绘状态）；`Renderer.paintTty()` /
  `paintPlain()` 双路径；readline detached sink；`output.write` 包装把一次性输出
  排进 `appended`（`setImmediate` 合批）；`rl.prompt`/`rl.setPrompt` 打补丁后
  既有 36 处调用点零改动；`usage`/`waiting` 事件处理；`/status` 用真实用量。
- **`src/core/loop.ts`**：`MAX_STEPS`/`MAX_BUDGET_CONTINUES` 提升为模块常量；
  `run()` 预算自动续跑（`budgetStuckInLoop` 标记排除循环检测）；`usage` 与
  `turn_start.prompt` 透传；心跳按静默计时（`touch()`）。
- **`src/llm/deepseek.ts`**：fetch 阶段与 chunk 阶段共用空闲看门狗（`fetchIdle` race）。
- **`src/ui/state.ts` / `src/ui/ui.ts`**：`contextWindow` 缺省 0；`fmtDuration`、
  `renderWaiting`、`composerPrompt`；表头运行计时与真实用量已在 0023 前置提交落地。

## 验证

- `test/paint.test.ts`（10 项）：VT 模拟器回放 `drawRegion`——重绘幂等、折行几何、
  输入光标、帧收缩无残留、一次性输出不重复、**分页下全快照逐行恰好一次**、`flushAll`。
- `test/tui-tty.test.ts`：`HARNESS_TTY=1` + mock SSE 端到端——整轮后
  「ALPHA/TANGO 各恰好出现一次」、表头真实用量 `42 / 1m`、心跳行、计时段、
  窄终端（40 列）折行不重复。
- `scripts/probe-screen.mjs`：LongCat 实跑回放（quick / long 两档），断言同上不变量。
- 实测（LongCat-2.5）：单轮 quick 与多文件长任务（`demo-app/` 三文件 + 800 字文档）
  全程无重复、表头 `2.6k / 1m` 为 API 真实值、长转录分页正常、`pnpm test` 全绿。

## 附录（2026-11-16 盯梢实测补修，D91–D92）

盯一次真实的拳皇游戏长任务（LongCat、51 个工具调用、25 分钟）时暴露并修掉两个
「跑不完」机制：

| # | 决策 | 选定 |
|---|---|---|
| D91 | 审批等待不计工具超时 | `runOne` 的超时时钟在 HITL 确认打开期间**停走**（`pauseClock`/`resumeClock`）。此前没人应答的确认会在 300s 后被算成「工具 bash 超时」，模型误判环境损坏、换命令再卡 5 分钟——这才是该会话「跑不完」的直接原因 |
| D92 | 确认后的杂散按键 | 确认解决后 2 秒内的单字母行（y/n/a）**吞掉**，不再当作插话文本喂给模型（实测驱动两次应答产生过 `inbox/splice "y"` 杂音） |

回归测试：`test/integration.test.ts`「a slow HITL decision does NOT eat the tool
timeout (D91)」——1.5s 工具预算 + 2.2s 审批延迟，断言工具照常执行成功。

## 已知取舍

- **缩窄终端窗口**时旧帧的硬折行会被终端重排，行数不可知：接受一次性的重影，
  之后逐帧恢复精确（加宽/改高度完全无损）。彻底解决需要 `DECRQSS`/同步输出等
  非通用能力，暂不引入。
- Ctrl+O 展开思维链只在**运行中**生效；落盘后的折叠行不再展开（scrollback 不可改写）。
- 预算自动续跑会以「继续」写入事件日志（透明、可审计），上限 5 次后必须人工介入。
