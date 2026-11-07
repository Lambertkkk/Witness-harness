# ADR 0005：max_tokens 策略与截断处理

> 状态：**已确认**（2026-11-07 与用户讨论）
> 承接 ADR 0001/0002/0004。原则不变：影响使用效果的决策先问用户。

## 官方事实（已核实）

| | 不设 `max_tokens` 时的默认 | 上限 | 备注 |
|---|---|---|---|
| DeepSeek (`deepseek-flash`) | 非思考 8K / **思考 64K**（`max` 档 128K） | 384K (393,216) | 输出 token 计入推理；[官方 API 参考](https://api-docs.deepseek.com/api/create-chat-completion) |
| LongCat-2.5 | 文档未写默认值 | **262,144** | `thinking_budget` 同样最大 262,144；[模型参数参考](https://longcat.chat/platform/docs/zh/api/model-params) |

`max_tokens` 是**每次模型请求**的上限，不是整个任务。agent 一轮会发多次请求（每次工具调用后再问一次），
所以限制是"单步"而非"单次任务"。

关键约束：
- **thinking 模式下 `reasoning_content` 也占输出预算**（LongCat 明确有 `thinking_budget`，
  DeepSeek 的 `completion_tokens_details.reasoning_tokens` 计入输出）。设太小会先把思维链挤没。
- 达到上限时 `finish_reason` 为 `length`，内容会被**截断**。
- LongCat 传超出范围的值会返回 400 `invalid_parameter`。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D18 | `max_tokens` | **不发送，保持 provider 默认**（不新增配置项、不猜一个上限） |
| D19 | 截断处理 | **补上明确提示**：收到 `finish_reason === 'length'` 时在事件流与 TUI 标出"输出被截断" |

**理由（用户视角）**：复杂重构 / 写长文件不该被拦腰截断；偶尔刷屏或成本波动可以接受。
不设值也让两边 provider 各自的默认生效，避免我们替官方猜一个数字。

**被否决的替代**：16K / 32K 固定上限（可能截断长代码）、自动续写（复杂 + 可能重复 + 成本翻倍）、
做成可配置旋钮（多一个无用旋钮，且用户明确说"不设"）。

## 实现约束

1. **继续不发送 `max_tokens` / `max_output_tokens` / `thinking_budget`**。
   `PROVIDERS` 能力表不新增字段；adapter 请求体保持现状。
2. **新增 `StreamEvent`：`{ type: 'truncated'; finishReason: string }`**，
   在 adapter 检测到 `finish_reason === 'length'`（或 LongCat Responses 的 `incomplete`）时发出。
3. **TUI**：显示一行明确的黄色提示「⚠ 本轮输出达到上限，内容可能被截断」；
   `--print` 打到 stderr（不污染 stdout 管道）；`--json` 作为一条事件输出。
4. **事件日志**：在 `item/assistant` 上记 `truncated: true`（可选字段），便于 eval 回放时识别。
5. **不要**据此自动重试或改写模型输出 —— 只提示，不改变行为。
6. 该提示对两个 provider 一致；DeepSeek 的 `length`、LongCat 的 `length`/`incomplete` 都覆盖。

## 未改变的决策

D1/D14 provider 策略、D12/D16 thinking、D13/D15 联网工具、D2~D11 全部保持不变。

## 仍待讨论（不擅自定）

交互中 `/think` 切换 / 审批"本次会话都允许" / TUI 按键与 Ctrl+C 语义 /
`--json` 字段版本 / `AGENTS.md` 多文件合并 / 压缩后重注入内容 / MCP / ACP / Web / 跨会话记忆 / 插件系统。
