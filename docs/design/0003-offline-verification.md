# 验证记录：离线端到端（无需真实 API key）

> 2026-11-07。目标：在用户尚未填 `DEEPSEEK_API_KEY` 时，尽可能把"能验证的"全部验证掉，
> 让最后一步只差"真实网络 + 鉴权 + 计费"。

## 方法

用一个本地 mock DeepSeek SSE 服务器（真实 OpenAI SDK → 真实 HTTP → 真实 SSE 解析），
驱动**真实的** `DeepSeekAdapter` + `AgentLoop` + 10 个工具 + 事件日志 + CLI 子进程。
不是 mock 掉内部函数，而是只在最外层的 HTTP 边界替换。

- `test/integration.test.ts`：mock server 跑在 vitest 进程内（因为 `AgentLoop` 是 async，不阻塞事件循环）。
- `test/cli.test.ts`：mock server 必须跑在**独立子进程**。踩过的坑：`spawnSync` 会阻塞 vitest 事件循环，
  导致同进程内的 server 永远无法应答 CLI 子进程的 HTTP 请求 → 死锁、子进程超时（`status: null`）。
  另外 CLI 会在 `process.stdin` 上建 readline，所以子进程必须 `stdio: ['ignore', ...]`。

## 结果：30/30 通过

| 测试文件 | 数量 | 覆盖 |
|---|---:|---|
| `test/core.test.ts` | 19 | 事件日志 / `deriveMessages()` / `reasoning_content` 往返 / `surface/replace` 只遮蔽 / 崩溃恢复 pending calls / resume / 路径越界 / 结果落盘 / 失败头尾裁剪 / bash 分类 / AGENTS.md / 10 工具 / 压缩阈值 / 死循环 / 工具读写编辑往返 |
| `test/integration.test.ts` | 7 | 简单流式 / 工具真实落盘 / **`reasoning_content` 原样回传（DeepSeek 400 约束）** / resume / **35 步长任务不崩 + JSONL 可回放 + toolCall=toolResult** / 死循环检测终止重复调用 / 审批拒绝路径 |
| `test/cli.test.ts` | 4 | `--json` 可解析 JSONL 且无 ANSI / `--print` 纯文本 / `--sessions` / `--resume` 恢复 |

另外：`pnpm exec tsc --noEmit` ✅、`pnpm run build` ✅（15 个 dist js）、源码 **1872 行**（≤2000 目标）。

## Wire 层确认（对照官方 API 文档 + 抓 mock 请求）

- `POST /chat/completions`，`model: deepseek-flash`，10 个 tools。
- **`thinking` 与 `reasoning_effort` 是顶层字段**（Python SDK 才需要 `extra_body`；JS SDK `create(body)` 直接展开 body）。
  依据：<https://api-docs.deepseek.com/api/create-chat-completion> 的 curl 示例即 `"thinking": {"type": "disabled"}`。
- thinking 开启时：`reasoning_effort: high` + `thinking: {type:'enabled'}`；关闭时：`reasoning_effort: 'none'` + `thinking: {type:'disabled'}`。
- 带 `tools` 的后续请求把每轮 `reasoning_content` 原样回传（测试断言了这一点）。

## 本轮发现并修复的真实缺陷

1. **`--print` 模式不输出答案**：`runOnce()` 只在 `mode === 'interactive'` 时创建 `Renderer`，
   `print` 模式下 `text_delta` 事件被丢进 undefined。→ 新增 `printSink()`，只输出最终文本与错误，无 ANSI、无会话 chrome。
2. **无 prompt 且 stdin 关闭时用空字符串请求模型**：`for await (const c of input)` 得到空串仍会发请求。→ 明确报"没有输入任务"。
3. **headless 输出混入会话信息行**：`--print` 会打印 `· 会话 … 日志 …`，污染管道。→ 仅 interactive 打印。

## 仍未验证（唯一剩余）

真实 DeepSeek API 的：网络连通、鉴权、余额/402、thinking 真实流式分片、
`web_search` / `web_fetch` 真实返回、计费。**这些必须等用户填 `DEEPSEEK_API_KEY`。**
mock 已覆盖协议与状态机，剩余风险集中在"真实服务端行为"这一层。

## 待用户拍板（不擅自定，见 README 末尾）

`max_tokens`（官方 thinking 默认 64K 输出）/ 交互中 `/think` 切换 /
审批是否要"本次会话都允许" / TUI 按键与 Ctrl+C 语义。
