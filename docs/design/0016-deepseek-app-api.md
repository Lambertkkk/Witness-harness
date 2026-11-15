# ADR 0016：接入 DeepSeek 全家桶应用 API（服务端联网工具）

> 状态：**已确认并实现**（2026-11-15 与用户讨论）
> 触发：DeepSeek 于 2026-11-13 发布「全家桶应用 API」——
> 联网搜索、深度思考搜索、阅读链接、文件解析、内容安全、会话标题等 App 能力
> 直接整合进原有 API，服务端执行，客户端零对接。
> 官方：[公告](https://api-docs.deepseek.com/zh-cn/news/news261113/) ·
> [构建 Chatbot](https://api-docs.deepseek.com/zh-cn/guides/build_a_chatbot) ·
> [联网工具](https://api-docs.deepseek.com/zh-cn/guides/web_tools)

## 事实核实（全部实测，非照抄文档）

| 项 | 结论 |
|---|---|
| `deepseek_web_search` / `deepseek_read_url` | ✅ 可用。实测 1.6s 返回，真实搜索 3 个查询词 |
| 旧接口 `/v1/tools/search`、`/v1/tools/fetch` | ✅ **仍然可用**，未废弃（HTTP 200） |
| 思考模式下的深度思考搜索 | ✅ 生效：一次提问自动 search → open_page ×2，带来源 |
| `title.enabled` 会话标题 | ✅ 返回「interface 与 type 区别」 |
| **客户端 function 工具 + 服务端工具** | ⚠️ **文档未写明的硬约束**（见下） |

### 文档没写的坑（实测发现）

```
400 tools: client tools can only be used together with
    `deepseek_web_search`, `deepseek_read_url`, `safety_check` or `title`
    in thinking mode
```

**非思考模式下，客户端 function 工具不能与服务端联网工具同请求。** 官方文档只提到
「其他 **server** 工具不能混用」，但真实限制更严。这直接决定了实现方案。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D49 | 联网工具形态 | **两者共存可配置**：`HARNESS_WEB_MODE=builtin\|tools\|off` |
| D50 | TUI 展示 | **一行进度 + 引用角标**（不展开搜索结果） |
| D51 | 本次范围 | 联网搜索 + 会话标题 + 用户元信息（文件解析后续再做） |

## 实现

### 三种 webMode

| 模式 | 行为 | 默认 |
|---|---|---|
| `builtin` | 请求里声明 `deepseek_web_search` / `deepseek_read_url`，**模型自主**搜索、服务端执行 | **DeepSeek 默认** |
| `tools` | 经典客户端工具 `web_search` / `web_fetch`（走 `/v1/tools/*`） | — |
| `off` | 无联网 | **LongCat 默认**（它没有该端点） |

优先级：`HARNESS_WEB_MODE` 环境变量 > provider 默认。

### 关键：thinking 关闭时自动回退

因为上面那个 400，`buildTools` 与 adapter 协同做降级：

- **builtin + thinking on** → 服务端工具；客户端 web 工具**不注册**（9 个本地工具）。
- **builtin + thinking off** → 不声明服务端工具（否则 400），
  **自动注册回客户端 `web_search`/`web_fetch`**，并 emit 一条 `notice` 警告。
  这样模型仍有联网能力，而不是「想联网却无工具」。

> 实测踩过：最初只做「不声明服务端工具」，结果模型在系统提示里看到「应联网查证」
> 却没有任何 web 工具，转而去翻工作区，答非所问。回退到客户端工具才正确。

### 服务端工具事件

流式响应里 `delta.server_tool_calls[].calls[]` 携带 `kind` / `action` / `queries` /
`url` / `sources`。adapter 解析成 `LLMChunk.server_tool`，loop 转成
`StreamEvent.server_tool`，TUI 渲染一行：

```
     🔍 深搜 DeepSeek 2026年11月 发布 / DeepSeek November 2026 release
     📄 阅读 https://www.ithome.com/1/026/960.htm
```

**这是纯展示**——工具已在服务端执行完，客户端不需要回传结果。

### 计费透明

`usage.server_tool_use`（`tool_search` / `tool_fetch` / `tool_image_search`）是**单独计费**的
工具调用次数。loop 在收到 usage 时 emit 一条 info notice 展示，避免用户只看到 token 账单。

### 会话标题

`title: {enabled:true}` → 响应带回标题 → 存为 `thread/title` 事件（append-only，可审计）。
`deriveMessages()` 跳过该事件（不产生消息）。
开关：`HARNESS_REQUEST_TITLE=on`（默认 off，因为多花 token）。

### 用户元信息

`userMeta`（默认 on）把**当前日期 + 时区 + 语言**写进 system prompt 的「运行环境」段。
这让模型不再靠训练数据猜"今年是哪年"，对「最新版本/最近发布」类问题影响很大。
放在稳定前缀里，不破坏 KV cache。

### 不改变

- 事件日志只**新增** `thread/title` 与若干 UI 事件，不改既有结构。
- `--json` 自动包含新事件；`--print` 的 stdout 仍是纯答案（notice 走 stderr）。
- 旧 `/v1/tools/*` 接口继续可用（`tools` 模式）。
- PTC、子 Agent、`/undo`、压缩、环境安全全部保留。

## 测试与实测

- `webmode.test.ts`（8 条）：默认值（DeepSeek→builtin / LongCat→off）、环境变量覆盖、
  四种组合下的工具集差异、**thinking off 时回退到客户端工具**、用户元信息注入/关闭。
- **真实 API 端到端**：
  - thinking on + builtin → 3 次 server_tool 事件（1 搜索 + 2 开页），
    含真实来源；`usage.server_tool_use.tool_search` 有值。
  - thinking off + builtin → 无 400，自动回退客户端 web 工具，模型成功联网作答。
  - `title.enabled` → 真实返回「interface 与 type 区别」。

122/122 测试通过（新增 8 条）。

## 仍待讨论（不擅自定）

- **文件解析**（PDF/Office/图片输入）——用户明确提到但本次未做，需先定 UI（怎么传文件）。
- **模型内容安全** `safety_check` ——对外提供服务时必须开，个人用可暂缓。
- OCR / ASR / TTS 独立接口 ——witness 是编码 CLI，暂无场景。
- `deepseek-v4-pro` 是否要作为可选模型。
- Responses API / Anthropic Messages API 协议是否要支持（目前只用 Chat Completions）。
