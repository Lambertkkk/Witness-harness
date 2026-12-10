# Witness × OpenCode 插件

让 Witness（通过 MCP 工具）把编码任务委托给本机安装的 **OpenCode** CLI 来完成：
写代码、修 bug、跑测试都可以交给它，Witness 负责派活和看结果。

## 前提

- 本机已安装 OpenCode：`npm i -g opencode-ai`，或参考 https://opencode.ai
- 能在终端执行 `opencode --version`

## 安装（两种方式任选）

**方式一（面板一键安装）**：打开 Witness → 右侧面板「MCP」→ 列表里的
「opencode（内置插件）」展开 → 点「安装到工作区」。它会把这个 MCP 服务器
写进当前工作区 `.harness/mcp.json`，下一轮对话即可使用。

**方式二（手动）**：把下面的条目加到工作区 `.harness/mcp.json` 的 `servers`
数组（脚本路径换成你机器上 `opencode-mcp.mjs` 的实际位置）：

```json
{
  "servers": [
    {
      "name": "opencode",
      "command": "node",
      "args": ["C:/path/to/plugins/opencode/opencode-mcp.mjs"]
    }
  ]
}
```

## 工具

| 工具 | 说明 |
|---|---|
| `opencode_status` | 检查 OpenCode 是否可用并返回版本 |
| `opencode_run` | 在后台启动 `opencode run "<任务>"`，立即返回 job id |
| `opencode_job` | 按 job id 轮询：运行中看实时输出，结束后拿完整结果 |

`opencode_run` 参数：`prompt`（必填）、`model`（provider/model）、`agent`、
`dir`（工作目录，缺省当前工作区）、`title`、`files`（附加文件）、`variant`、
`session` / `continueLast` / `fork`（续接会话）、`auto`（自动批准 OpenCode
内部权限请求，危险，默认关）。

任务是异步的：先拿到 job id，再用 `opencode_job` 轮询到 done/error。
这样不受 MCP 单请求超时（默认 60s）限制，几分钟的任务也没问题。

## 环境变量

- `OPENCODE_BIN`：直接指定 opencode 可执行文件路径（一般不需要；
  插件会自动解析 npm 安装的 `opencode.exe`）。

## 说明

- 插件本体是一个零依赖的 Node MCP 服务器脚本，无需 npm install；
- 任务的实际修改发生在 `dir` 指定的工作区里，和 Witness 共用同一目录，
  派活前请确认目录无误；`auto=true` 等于让 OpenCode 无人看守地执行，
  请在隔离/可回滚的工作区里使用。
