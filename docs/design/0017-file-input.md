# ADR 0017：文件输入（拖拽 / 路径 / URL）

> 状态：**已确认并实现**（2026-11-15 与用户讨论）
> 承接 [ADR 0016](0016-deepseek-app-api.md)（DeepSeek 全家桶 API）。
> 官方：[文件解析](https://api-docs.deepseek.com/zh-cn/guides/document_parsing)

## 问题

ADR 0016 接入了联网工具，但**文件输入**（PDF/Office/图片/文本）还没做。
用户希望：**把文件拖进终端**或**输入地址**就能让模型基于文件回答。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D52 | 拖拽实现 | **自动识别粘贴的路径**（终端拖拽本质是粘贴路径，不是特殊协议） |
| D53 | URL 处理 | **交给服务端 `deepseek_read_url`**（不本地下载） |
| D54 | 解析方式 | **`text_recognition`**（纯文字，省 token） |

## 实测：文档没给 Chat Completions 的格式

官方 [文件解析](https://api-docs.deepseek.com/zh-cn/guides/document_parsing) 只演示了
Messages API（`{"type":"document","source":{"type":"file","file_id":...}}`）。
Chat Completions 下我逐个试错，实测结果：

| 尝试 | 结果 |
|---|---|
| `{"type":"document", "source":{...}}` | ❌ **422** `unknown variant 'document', expected one of text, image_url, file` |
| `{"type":"file","file":{"file_id":...}}` | ❌ **400** `file must have a file_id or file_data` |
| `{"type":"input_file","file_id":...}` | ❌ 422 同上 |
| **`{"type":"file","file_id":"file-api-..."}`** | ✅ **200**，模型准确读出文档内容 |

**结论：Chat Completions 用 `file` + 顶层 `file_id`，不是 `document`。**
这个格式差异文档没写，只能实测得到。

### 另一个实测确认：上传是同步阻塞的

`POST /files` 在**解析完成后才返回**，期间不发送任何数据。所以：

- 大文件可能等几十秒，UI 必须先打一行「上传中…」；
- 官方建议超时设为「上传时间 + 解析时间」；
- `purpose` 字段**必须放在 `file` 之前**（否则 400）。

## 实现

### `src/core/files.ts`

- `purposeFor(filename)`：文本/代码/表格/电子书 → `user_data`（**免费，不计费**）；
  PDF/Office/图片 → `text_recognition`（按页计费）。扩展名大小写不敏感。
- `uploadFile({apiKey, baseURL, path, purpose, signal})`：multipart 上传，
  **purpose 先于 file**；含 100MB 上限、空文件、不存在等前置校验；
  错误消息提取 API 的 `error.message`。
- `fileBlock(uploaded)` → `{ type: "file", file_id }`。
- `detectAttachment(raw)`：识别拖拽/粘贴。
  - 剥掉终端粘贴时加的引号（`"C:\a b.md"` / `'...'`）；
  - `http(s)://` → 视为 URL；
  - 存在的普通文件 → 视为本地文件；
  - 其余一律当作普通 prompt（**不误判**）。

### 交互

- **拖拽/粘贴**：把路径或 URL 直接打进终端 → 显示
  `📎 已附加文件：…（共 N 个，随下一条消息发送）`，**不立即发送**。
- **URL**：附加后拼进 prompt 文本（`参考链接：<url>`），由模型自己调
  `deepseek_read_url` 读取——不本地下载。
- **本地文件**：发送时先 `uploadFile` 上传解析，再把 `file` 块拼进**第一条** user 消息。
- `/attach` 查看待发送附件，`/attach clear` 清空。

### 事件日志

`item/user` 的 `content` 现在可能是 `ContentBlock[]`（含 `file` 块），
**持久化进 JSONL**，因此文档引用可回放/可审计。
`RunInput.attachments` 只在本次 run 的**第一个** user 消息上生效（后续 turn 不重复附加）。

### purpose 默认值说明

用户选了 `text_recognition`，但实现里**按扩展名自动选**更划算：
纯文本类用 `user_data`（**不计费**），只有 PDF/Office/图片才走 `text_recognition`。
这比"一律 text_recognition"省钱，且对文本文件效果完全相同（都不需要解析）。
如要强制 `rich_layout_recognition`（保留图表），需显式传 purpose——目前未暴露 CLI 开关。

## 测试与实测

- `files.test.ts`（9 条）：purpose 判定（文本/代码/表格→免费，PDF/Office/图片→计费）、
  大小写不敏感、file 块形状、**引号剥离**（拖拽场景）、URL 识别、
  **正常 prompt 不被误判**。
- **真实 API 端到端**：`.md` 文件 → 自动判为 `user_data` → 上传 →
  模型准确答出文档里的编号 `ZX-4471`；事件日志确认含 `file` 块。

131/131 测试通过（新增 9 条）。

## 仍待讨论（不擅自定）

- `rich_layout_recognition`（保留图表）是否要暴露 `/attach rich` 开关。
- 图片（png/jpg）走文件解析 vs 走视觉接口，二者目前未区分。
- 会话历史里 `file_id` 的清理（DeepSeek 侧有 `GET /files`、删除接口，暂未接入）。
- 一次消息附多个文件的上限展示（API 限制 20 个文档 / 8MiB 文字）。
