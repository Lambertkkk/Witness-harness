# witness-harness

[English](README.md) | 简体中文

基于 TypeScript 与 Node.js 从零自研的终端 Coding Agent Harness，不依赖 LangChain 等上层编排框架。

`witness-harness` 将大模型视为确定性运行时中的非确定性规划器，围绕事件溯源日志、路径读写锁并发调度、分层上下文治理、工作区沙箱隔离及影子 Git 原子回滚构建可控的自主编码闭环。

## 核心特性

- **事件溯源状态机**：采用 Append-Only JSONL 会话日志与 `deriveMessages()` 投影机制，原生支持崩溃恢复（`TOOL_OUTCOME_UNKNOWN`）、离线回放与 `--resume` 断点续跑。
- **因果序并发与路径读写锁**：保留模型工具调用源序，仅将连续可并行工具合批执行，配合按路径的读写互斥锁（`pathlock`）及目录祖先重叠检测，消除并行编辑脏读与覆盖冲突。
- **三层上下文工程**：支持大结果落盘给路径、失败输出头尾裁剪、基于真实 `prompt_tokens` 触发的 LLM 结构化摘要压缩（`/compact`），配合只读探索子 Agent 与 TS/JS 导出符号索引抑制 Context Rot。
- **工作区沙箱与 HITL 审批**：支持悬空软链接逃逸拦截、`.env` 与私钥文件保护、引号感知命令分类、子进程凭据剥离脱敏，以及 `[y] yes / [n] no / [a] always / [c] cancel` 交互审批。
- **原子级 `/undo` 回滚**：通过隔离裸仓库（`.harness/shadow.git`）在首次写操作时懒加载快照，实现对话历史与本地磁盘文件的同步回滚。
- **多模型配置与 MCP 扩展**：内置 DeepSeek、LongCat、OpenAI、OpenRouter、SiliconFlow、Ollama 及自定义 OpenAI 兼容接口支持，接入 stdio MCP Server 与 Markdown 技能体系。
- **无闪烁终端界面**：基于同步输出协议（`\x1b[?2026h/l`）实现行级差分重绘，支持思考链自动折叠（`Ctrl+R` 展开）、运行中实时插话及离线 `--demo` 预览。

## 快速开始

### 1. 安装

```bash
git clone https://github.com/Lambertkkk/Witness-harness.git
cd Witness-harness
pnpm install
```

### 2. 运行（首次启动引导）

直接启动即可。若尚未配置 API Key，交互式向导会引导选择供应商、填写接口信息并持久化保存：

```bash
pnpm dev
```

无需 API Key 离线预览界面效果：

```bash
pnpm dev --demo
```

### 3. 命令行与 Headless 模式

```bash
pnpm dev "为 CLI 增加 --version 参数"       # 一次性交互任务
pnpm dev --print "解释 src/core/loop.ts"      # 纯文本输出
pnpm dev --json "列出 src 下的 TypeScript 文件" # JSONL 事件流管道
pnpm dev --provider deepseek "重构鉴权模块"    # 指定模型供应商
pnpm dev --sessions                           # 查看历史会话
pnpm dev --resume <id> "继续完成剩余重构"       # 恢复指定会话
```

## 常用斜杠命令

| 命令 | 说明 |
|---|---|
| `/model [id\|别名]` | 切换模型或自定义配置档案 |
| `/model add <别名> <baseURL> <modelId> [apiKey]` | 添加自定义 OpenAI 兼容模型 |
| `/models` | 从当前服务端查询可用模型列表（`GET /models`） |
| `/config` | 重新打开模型与 API Key 配置向导 |
| `/think [on\|off\|auto]` | 切换或开启自适应思考模式 |
| `/sandbox [on\|off\|ro]` | 切换 `workspace-write`、`danger-full-access`、`read-only` 模式 |
| `/compact [focus]` | 手动压缩早期对话为结构化摘要 |
| `/undo` | 回滚上一轮对话与本地工作区文件 |
| `/retry` | 重试上一次失败的指令 |
| `/skill` / `/mcp` | 查看或开关 Markdown Skills 与 MCP Server |
| `/status` / `/help` | 查看 Token 用量、上下文占用与命令帮助 |

## 目录结构

```text
src/
  core/
    types.ts          核心契约（事件、消息、工具、配置）
    config.ts         环境变量与用户配置加载、供应商预设
    user-config.ts    全局持久化配置（~/.witness-harness/config.json）与 .env 写入
    session.ts        Append-Only JSONL 日志与 deriveMessages() 投影
    loop.ts           AgentLoop：ReAct 循环、插话双队列、路径读写锁并发批处理
    compression.ts    三层上下文压缩与 SHA-256 死循环检测
    checkpoint.ts     Lazy CoW 影子 Git 快照与 /undo 原子回滚
    pathlock.ts       跨调用路径读写锁队列（祖先重叠检测与中止清理）
    subagent.ts       物理只读探索子 Agent
    verification.ts   批尾增量诊断与结束前验证门禁
    mcp.ts            JSON-RPC 2.0 stdio MCP 客户端
    skills.ts         全局与项目级 Markdown 技能注册表
    symbols.ts        轻量 TS/JS 导出符号索引
  llm/
    deepseek.ts       OpenAI 兼容流式适配器与思考链回传
    stream-watchdog.ts 双阶段流式空闲超时看门狗
  tools/
    filesystem.ts     read_file（含过期校验）、write_file、edit_file、glob、grep、list_dir
    bash.ts           引号感知命令分类器、WSL2 与 Win32 进程树执行
    runscript.ts      PTC 脚本批处理（Node.js / Python）与危险源码扫描
    env.ts            子进程凭据黑名单剥离与流式输出脱敏
    helpers.ts        软链接安全的 confinePath 与敏感文件屏蔽
  ui/                 同步终端重绘器、命令补全与主题
  cli.ts              CLI 入口、配置向导与交互式 REPL
```

## 开发与测试

```bash
pnpm run check   # TypeScript 类型检查（tsc --noEmit）
pnpm run build   # 编译输出到 dist/
pnpm test        # 运行 Vitest 测试套件
```

## 开源协议

[MIT](LICENSE)
