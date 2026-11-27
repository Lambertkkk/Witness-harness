# ADR 0036：路径分桶并发、HTTP Client 复用与自适应阶段思考（`/think auto`）

> 状态：**已确认并实现**（2026-11-24）
> 解决：消除多文件批量修改的串行等待、重置 HTTP 连接的握手耗时，以及单步工具往返中冗长的思维链生成耗时。

## 背景与痛点

在 Coding Agent 的全链路耗时分析中：
1. **多文件串行瓶颈**：原设计中 `edit_file` / `write_file` 被硬编码为 `parallel: false`。即便修改的是互不相干的文件，依然被强制拆分成多个串行步，无法发挥底层 `PathLocker` 的读写锁潜力。
2. **连接重复握手**：CLI 每轮输入重新实例化 `AgentLoop` 与 `DeepSeekAdapter`，导致连接池被重置，每一轮交互都额外支付 TLS/TCP 握手开销（300~500ms）。
3. **思考链无差别全量展开**：在默认开启 `thinking` 模式下，即便是一个简单的读文件或行修改，推理模型也会生成 1,500 ~ 4,000 个思维链 token，中间每一步空等 30~80 秒。

## 设计与决策

| # | 决策 | 选定 |
|---|---|---|
| D113 | 路径分桶并发 | **同路径源序串行，异路径满血并发（Path-Bucketed Concurrency）**：`write_file` / `edit_file` 设为 `parallel: true`；同批次内相同路径按输出顺序串联 Promise 链，不同路径并行执行；并发写操作通过 `snapshotPromise` 守卫单次快照 |
| D114 | 连接长存复用 | **Session 级 Adapter 单例**：在 `InteractiveState` 缓存 `DeepSeekAdapter`，仅在换模型/换 Key 时重置，复用 Node 22 原生 Keep-Alive 连接池 |
| D115 | 阶段自适应思考 | **`/think auto` 模式**：Turn 1 首步开启深思；中间机械工具推进阶段降级为低/无思考；遇到工具报错或 Stop Hook 打回时自动恢复深度思考；**保持 Model ID 恒定**，绝不击穿 KV Cache |
| D116 | 网关参数防御 | 请求体带 `thinking` 遇到第三方代理报 400（unknown field）时，自动剥离字段重试一次，兼容所有代理中转 |

## 实现

1. `src/tools/filesystem.ts`：
   - `write_file` 与 `edit_file` 声明 `parallel: true`。
2. `src/core/loop.ts`：
   - `executeBatch` 内部使用 `pathChains` 实现同路径严格源序串行、异路径并发。
   - `ensureSnapshot` 引入 `snapshotPromise` 守卫并发批次下的影子 Git 快照一致性。
   - `runTurn` 增加自适应思考逻辑（`thinkingMode === "auto"`）。
   - 构造函数支持接收外部共享的 `adapter` 实例。
3. `src/cli.ts`：
   - `InteractiveState` 维护 `adapter` 单例并在 `runOnce` 中复用。
   - `/think` 增加 `auto` 档位支持（`/think on|off|auto`）。
   - `/model` 切换时清理 `state.adapter`。
4. `src/llm/deepseek.ts`：
   - `stream` 与 `streamOnce` 支持运行时单次调用的 `overrides` 参数。
   - 增加针对代理网关未知 `thinking` 字段的自动剥离重试机制。

## 验证

- `test/toolorder.test.ts`：
  - `ADR 0036: parallel write to multiple files and same-file ordered chaining`（多文件并行写入 + 同文件串行保证）。
- `test/models.test.ts`：
  - `ADR 0036: parses thinkingMode on/off/auto`。
- `test/interactive.test.ts`、`test/core.test.ts` 全局回归通过。
