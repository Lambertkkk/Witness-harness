# ADR 0002：第二轮使用体验决策（模型细节 / 工具 / 压缩 / 项目指令）

> 状态：**已确认**（2026-11-07 与用户逐题讨论）
> 承接 [ADR 0001](0001-decisions.md)。原则不变：**影响使用效果的决策先问用户**。

## 决策集

| # | 决策 | 选定 | 影响的使用效果 | 备注 |
|---|---|---|---|---|
| D6 | 具体模型 | **`deepseek-flash`**（DeepSeek-V4.1-Flash-1017） | 响应速度、成本、1M 上下文、工具调用稳定性 | 用户填 "deepseek v4.1flash"，官方 API ID 为 `deepseek-flash`；`deepseek-v4-flash` 是已退役的兼容旧名。[官方文档 2026-11-05](https://api-docs.deepseek.com/quick_start/pricing) |
| D7 | 输出风格 | **简洁干练** | system prompt 与 TUI 渲染密度 | 先说结论，工具调用给一行状态，不倒大段结果 |
| D8 | bash 权限 | **敏感命令才问** | 打断频率 | 只读（ls/git status…）直接放行；写文件/装包/删除/网络请求弹确认 |
| D9 | 工具集 | **9 个 + 联网工具 = 11 个**（LongCat 9 个） | 模型能力面；权限规则条数 | 见下表 |
| D10 | 上下文预算 | **动态阈值 + 前两层压缩** | 30 轮后不炸、不额外花 token | 先做结果落盘 + 老结果头尾裁剪，暂不做 LLM 摘要 |
| D11 | 项目指令 | **支持 `AGENTS.md`，不做跨会话记忆** | 会不会"记得这个项目的规矩" | 启动注入、压缩后重注入；跨会话记忆推迟到 v1.5 |
| D12 | thinking 模式 | **开启 + TUI 折叠显示** | 响应速度、成本、终端刷屏 | 官方默认开启、默认 effort `high` |
| D13 | 联网实现 | **DeepSeek 官方 Search + Fetch** | 联网质量、依赖数、额外计费 | 同一 key / 同一 baseURL；不接第三方 |

## 工具集（D9，DeepSeek 11 个硬编码）

| # | 工具 | 分类 | 说明 |
|---|---|---|---|
| 1 | `read_file` | 只读 | offset/limit；大文件截断并提示继续 |
| 2 | `write_file` | 写（工作区内） | 需先 read |
| 3 | `edit_file` | 写（工作区内） | str-replace：read-before-edit / 精确唯一匹配 |
| 4 | `bash` | 执行 | 超时 300s；敏感命令走审批（D8） |
| 5 | `run_script` | 执行（PTC） | [ADR 0008](0008-ptc.md)：直接跑 JS/Py 小脚本，批量编码省神归；危险特征继承 bash 审批 |
| 6 | `glob` | 只读 | 结果上限 100 |
| 7 | `grep` | 只读 | 结果上限 100，给文件+行号 |
| 8 | `list_dir` | 只读 | — |
| 9 | `todo_write` | 状态 | 让模型自己维护计划 |
| 10 | `web_search` | 联网（只读） | `POST /v1/tools/search`，count ≤ 10（仅 DeepSeek） |
| 11 | `web_fetch` | 联网（只读） | `POST /v1/tools/fetch`，URL ≤ 8192（仅 DeepSeek） |

**联网工具事实**（[官方 Search & Fetch 文档](https://api-docs.deepseek.com/guides/search)）：
- Base URL `https://api.deepseek.com`，`Authorization: Bearer <DEEPSEEK_API_KEY>`，与 chat 同一个 key。
- Search 返回重排结果：`title / url / snippet（100–200 字，给 UI）/ summary（600–800 字，给模型）/ content / authority / date`；`count` 1–50，`need_content` 控制是否带正文。
- Fetch 返回 `{title, content}`（Markdown）。
- **按成功请求计费 $0.75 / 1000 次**；失败、空结果、超时不计费。QPS：Search 100 / Fetch 25。
- 错误：402 余额不足、403 安全策略拒绝、404 取不到内容、429 限流；408/429/5xx 可重试，其余 4xx 不可盲重试。

## DeepSeek 关键约束（[Thinking Mode 官方文档](https://api-docs.deepseek.com/guides/thinking_mode)）

这一段是**实现级硬约束，不是可选项**：

1. **thinking 默认开启，默认 effort `high`**。OpenAI 格式控制：`reasoning_effort: "low"|"high"|"max"` + `extra_body: {"thinking": {"type": "enabled"|"disabled"}}`。
2. **`reasoning_content` 与 `content` 同级返回**。开启 thinking 时，模型先输出思维链，再输出最终答案。
3. ⚠️ **带 `tools` 的请求，所有后续请求必须完整回传之前每一轮的 `reasoning_content`，否则 API 返回 400**。官方原话：*"If your code does not correctly pass back `reasoning_content`, the API will return a 400 error."*
   → **推论**：`reasoning_content` 必须作为事件存进 JSONL，并在 `deriveMessages()` 里原样投影回 assistant 消息。这正是"日志是唯一真相"的又一次胜利。
4. 不带 `tools` 时，`reasoning_content` 回传会被忽略（我们始终带 tools，所以不适用）。
5. thinking 模式下 `temperature` / `presence_penalty` / `frequency_penalty` 无效（设了不报错但不生效）；`deepseek-flash` 的 `top_p` 仅在 thinking 模式生效，范围 0.95–1.0。
6. `deepseek-flash` 支持 Vision；我们第一期工具不传图片，但 adapter 不应对图片报错。
7. `reasoning_effort` 映射：minimal/low→low，medium/high/xhigh→high，max/ultra→max。

## TUI 折叠策略（D7 + D12）

- 终端**默认只显示**：最终回答文本、工具调用一行状态（`▸ read_file src/foo.ts`）、工具结果摘要（成功/失败 + 行数）、审批提示、错误。
- **思维链折叠**：写入 JSONL 与 `--json` 事件流（完整），交互 TUI 里默认收起为一行 `… 思考中 (N 字)`，可按键展开。
- 大结果**不倒进终端**：成功结果超阈值落盘给路径，失败结果头尾摘录（Claude Code 约束）。

## Compression 策略（D10）

```
第 1 层 落盘（零 LLM）：工具结果 > 25K token / bash > 30K 字符 → 写临时文件，上下文只留路径+摘要
第 2 层 规则裁剪（零 LLM）：老工具结果只留头尾；图片 offload；保留最近 K 轮完整
第 3 层 LLM 摘要（暂不做）：阈值绑定模型 context limit，不硬编码百分比
```

阈值取 `contextWindow`（1M，实测自 DSH `defaultContextWindow`）的**动态比例**，通过 `DEEPSEEK_CONTEXT_WINDOW` 可覆盖。

## 权限规则（D3 + D8）

三态 `allow / ask / deny`，一次性授权，静默 ≠ 批准。

| 类别 | 例子 | 动作 |
|---|---|---|
| 只读工具 | read_file / glob / grep / list_dir / web_search / web_fetch | **allow** |
| 只读 bash | `ls` `git status` `git log` `cat` `rg` `find` `pwd` `which` | **allow** |
| 工作区内写 | write_file / edit_file / todo_write | **allow**（路径经 canonicalize 检查在 workspaceRoot 内） |
| 越界写 | 路径 canonicalize 后不在 workspaceRoot | **deny** + 提示 |
| 敏感 bash | 删除 / 装包 / git push / 网络请求 / 管道到 shell / 提权 | **ask**（一次性） |
| 审批无应答 | — | **deny**（fail closed） |

匹配规则**做在结构化命令上，不做自由文本子串**（`cd /tmp && rm` 可绕过 `Bash(command:rm *)`）。

## 尚未讨论（到对应阶段前再问用户）

- 交互 TUI 的具体按键布局、颜色主题、展开思维链的快捷键
- `--json` 事件流的具体字段与版本号
- `AGENTS.md` 的加载顺序 / 多文件合并规则 / 大小上限
- resume / fork 的 CLI 交互形态
- 死循环检测窗口参数（默认抄 crush 10/5）
- 压缩后重注入哪些内容
- 后续：多 provider / MCP / ACP / Web / 跨会话记忆 / 插件系统
