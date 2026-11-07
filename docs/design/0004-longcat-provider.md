# ADR 0004：新增 LongCat-2.5 provider（与 DeepSeek 并存、可切换）

> 状态：**已确认**（2026-11-07 与用户讨论）
> 承接 ADR 0001（D1 主模型）/ 0002（D12 thinking、D13 联网）。原则不变：影响使用效果的决策先问用户。

## 背景

用户提供 `ak_...` 格式的 key，要求"用 longcat 2.5 试试"。经查证：LongCat 是美团 LongCat 开放平台，
其 Chat Completions 接口**刻意对齐 DeepSeek 的 thinking 格式**，官方文档甚至专门有
[DeepSeek Harness 配置页](https://longcat.chat/platform/docs/zh/deepseek-harness)。

## 已实测事实（2026-11-07，用用户提供的 key，3 个最小请求，约 100 tokens）

| 项 | 结果 |
|---|---|
| `POST https://api.longcat.chat/openai/v1/chat/completions` | **HTTP 200**，`LongCat-2.5` 正常应答 |
| 模型 ID | `LongCat-2.5` |
| 鉴权 | `Authorization: Bearer <ak_...>` ✅ |
| **流式 + 带 `tools` 的请求** | ✅ HTTP 200，无 400 |
| **`reasoning_content` 流式 delta** | ✅ 与 DeepSeek 完全同构（delta 同级字段） |
| `thinking: {type: enabled\|disabled}` | ✅ 顶层字段，默认开启 |
| `reasoning_effort` | ❌ **完全不生效**：传 `none` + `thinking:enabled`，模型仍思考 93 字 |
| `/v1/tools/search` | ❌ **HTTP 404**（LongCat 没有 Search/Fetch 端点） |
| 上下文窗口 | 1,048,576（官方文档） |
| 最大输出 | 262,144 |
| `temperature` | 思考模式固定 1.0，关闭时固定 0.7 |

**结论：现有 `DeepSeekAdapter` 可原样复用**，只需按 provider 调整请求字段与工具集。

参考：[Chat Completions API](https://longcat.chat/platform/docs/zh/api/chat) ·
[Responses API](https://longcat.chat/platform/docs/zh/api/responses) ·
[Cherry Studio 接入](https://longcat.chat/platform/docs/cherry-studio) ·
[DeepSeek Harness 接入](https://longcat.chat/platform/docs/zh/deepseek-harness)

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D14 | provider 策略 | **两个都留，可切换**（DeepSeek 仍为默认；LongCat 通过环境变量 / CLI 参数选择） |
| D15 | LongCat 下的联网工具 | **去掉** `web_search` / `web_fetch`（10 → 8 个工具） |
| D16 | LongCat 下的 thinking | **保持开启**（延续 D12；去掉无效的 `reasoning_effort` 字段） |
| D17 | key 存放 | **写入项目根 `.env`**（已在 `.gitignore`，不提交） |

## 由决策推导的实现约束

1. **不引入第二个 adapter 类**。两个 provider 共用同一个 OpenAI 兼容流式实现，
   通过 `Config.provider` 区分差异（最小改动，符合"先做 2 个再抽象"的既定原则）。
2. **provider 差异表**（唯一真源放在 config/llm 层）：

| 行为 | DeepSeek | LongCat |
|---|---|---|
| baseURL | `https://api.deepseek.com` | `https://api.longcat.chat/openai/v1` |
| model | `deepseek-flash` | `LongCat-2.5` |
| 环境变量（key） | `DEEPSEEK_API_KEY` | `LONGCAT_API_KEY` |
| `thinking` | ✅ 顶层 | ✅ 顶层（默认开启） |
| `reasoning_effort` | ✅ 生效（low/high/max） | ❌ 不发送 |
| `reasoning_content` 回传 | ✅ 必须（否则 400） | ✅ 同样处理（保守起见一致） |
| 上下文窗口 | 1,000,000 | 1,048,576 |
| `web_search` / `web_fetch` | ✅ 官方端点 | ❌ 不注册 |
| 工具总数 | 10 | 8 |

3. **切换方式**：`HARNESS_PROVIDER=deepseek|longcat`（默认 deepseek），
   CLI 增加 `--provider <name>` 覆盖。key 分别读 `DEEPSEEK_API_KEY` / `LONGCAT_API_KEY`。
4. **日志仍记录实际 provider/model**（`request/header` 事件已有 model 字段，另加 provider）。
5. `.env` 中同时可放两个 key，互不干扰；`requireApiKey` 只校验当前 provider 的那个。

## 未改变的决策

D2（通用编码 CLI）、D3/D8（权限）、D4（TUI+--json）、D5（自己每天能用）、
D7（简洁干练）、D9（工具集，仅 provider 维度按 D15 裁剪）、D10（压缩）、D11（AGENTS.md）
全部保持不变。

## 仍待讨论（不擅自定）

`max_tokens`（LongCat 最大输出 262,144；DeepSeek thinking 默认 64K）/
交互中 `/think` 切换 / 审批"本次会话都允许" / TUI 按键与 Ctrl+C 语义。

---

## 真实 API 端到端验证（2026-11-07，两个 key 均已写入 .env）

| 场景 | DeepSeek | LongCat-2.5 |
|---|---|---|
| 纯问答 `--print` | 1.4s →「DS正常」 | 2.9s →「LC正常」 |
| 带 `read_file` 工具调用 | **2.5s** → `hello-from-harness` | **5.5s** → `hello-from-harness` |

两个 provider 均验证了：thinking 流式分片、`reasoning_content` 原样回传、
tool 结果消息携带 `name`（LongCat 强制要求）、工具真实执行读文件。

### 真实调用暴露并修复的 4 个缺陷（mock 未覆盖）

1. **assistant `tool_calls[].name` 为空**：adapter 返回扁平 `{id,name,arguments}`，
   但 loop 里走 `toToolCalls()`（期望 OpenAI 嵌套 `{id,function:{name,...}}`）→ `name:""`。
   LongCat 随后报 `Cannot resolve tool name for tool_call_id='call_...'`。
   → 改为直接构造；并在 wire tool 消息上补 `name`（DeepSeek 忽略多余字段）。
   已加回归断言：assistant.tool_calls[0].name === 'write_file'，tool 消息带 name。
2. **`DEEPSEEK_BASE_URL` 改名后 mock 测试真的打到了生产 API**（假 key 得 401，无费用）。
   → 保留 `DEEPSEEK_*` / `LONGCAT_*` 别名；`HARNESS_*` 通用变量优先；
   CLI 测试显式把两个真实 key 置空、baseURL 指向 mock 端口。
3. **从子目录运行时读不到 `.env`**（dotenv 默认 cwd）→ 改为从 harness 安装根
   （`import.meta.url` 上溯两级）加载，再叠加项目目录的 `.env`。
4. **headless 进程不退出**：答案已打印但 OpenAI SDK 的 undici keep-alive socket
   让事件循环存活（实测挂 302s）→ headless 完成后显式 `process.exit(0)`。

### 能力表最终值（代码唯一真源：`src/core/config.ts` 的 `PROVIDERS`）

| | DeepSeek | LongCat |
|---|---|---|
| key 环境变量 | `DEEPSEEK_API_KEY` | `LONGCAT_API_KEY` |
| baseURL | `https://api.deepseek.com` | `https://api.longcat.chat/openai/v1` |
| model | `deepseek-flash` | `LongCat-2.5` |
| contextWindow | 1,000,000 | 1,048,576 |
| reasoning_effort | 发送 | **不发送** |
| 工具数 | 10 | 8 |
| `thinking` | 顶层 | 顶层 |
| tool 消息 `name` | 发送（被忽略） | 发送（必需） |
