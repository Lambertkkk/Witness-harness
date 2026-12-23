# Witness

[English](README.md) | 简体中文

[![CI](https://github.com/Lambertkkk/Witness-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/Lambertkkk/Witness-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Witness 是一个编码 Agent 框架，有两个面孔：可在终端驱动的确定性 TypeScript Agent 内核，以及建立在它之上的 Windows 桌面客户端。** 它将大模型视为确定性运行时中的非确定性规划器——Append-Only 事件溯源日志、路径锁并发调度、分层上下文治理、工作区沙箱、作用域化的人工审批、影子 Git 原子回滚——让长时间自主任务保持可审计、可恢复、可随时中断。

它针对 **DeepSeek V4.1 Flash 1214** 做了端到端适配（当前 `deepseek-flash` 的后端）：并行工具调用、长程任务、已训练的 Computer Use 与官方视觉能力都贯通进了框架，而不是外挂。

## 亮点

- **事件溯源会话**：每回合都是 Append-Only 的 JSONL 日志，消息是纯投影。恢复、fork、回放与崩溃恢复（`TOOL_OUTCOME_UNKNOWN`）都来自日志本身，不依赖旁路状态。
- **因果序并发**：工具批次按模型源序执行，连续的独立调用并行运行，配合按路径的读写锁与目录祖先重叠检测——独立调用互不污染，有依赖的绝不竞态。
- **DeepSeek 1214 深度适配**：按模型能力位（视觉 / Computer Use / 上下文）驱动工具注册、图片门控与提示词；模型专属提示段引导并行调用、PTC 批处理与长程拆解。
- **Computer Use 与内置浏览器**：截图定位的鼠标/键盘工具（跨 DPI 缩放正确换算）+ 按应用审批作用域；内置浏览器后台运行，模型可导航、快照、执行脚本而不抢焦点。
- **通用子代理（ADR 0050）**：DSH 式委托——`spawn` 新 Agent 或 `fork` 当前对话，前台一次性或后台可续；`send_message` / `interrupt_agent` / `list_agents` 齐全，深度由配置封顶。
- **三层上下文工程**：大输出落盘给路径、失败输出头尾裁剪、基于真实 `prompt_tokens` 触发的结构化 LLM 摘要压缩（`/compact`），压缩后仍重新注入项目约定。
- **作用域审批与三档沙箱**：「始终允许」按作用域记忆而非工具名——bash 按程序+子命令、脚本按语言（安全）或内容哈希（危险）、电脑操作按前台应用、MCP 按 server/tool、浏览器 eval 按脚本哈希。三档沙箱（工作区 / 信任只读 / 关闭）；凭据文件在任何档位（含 Full Access）都不可达。
- **原子 `/undo`**：隔离裸仓库影子 Git（`.harness/shadow.git`）在回合边界快照工作区，对话与磁盘一起回滚——检查点后新建的文件被删除，既有文件永不误伤。
- **天生前缀缓存友好**：工具定义与技能目录按名排序、易变环境信息放系统提示末尾、API 回报的缓存命中 token 在界面实时呈现；长会话在可上报缓存的路由上普遍 85%+ 命中。
- **桌面客户端**：Electron + React：窗口化转录渲染（80 节点锚定窗口）、真 PTY 终端（底部条/右侧坞位、可展开的内联终端卡、结果一键发回对话）、流式 SenseVoice 听写、QQ 式区域截图、系统托盘后台模式、8 套主题的设计令牌体系（生成 CSS + lint 强制）。
- **手机远程客户端**：可选附加组件 [`witness-remote/`](witness-remote/README.md)，通过带设备令牌的 Tailscale Funnel 在 Android 上继续同一个 Witness 会话；电脑端设置在左侧提供独立的「远程连接」页。

## 快速开始

### 桌面端（源码运行）

```powershell
git clone https://github.com/Lambertkkk/Witness-harness.git
cd Witness-harness
pnpm install            # 服务端（CLI/TUI + stdio server）
cd desktop
pnpm install            # Electron 客户端
pnpm dev:electron       # Vite + Electron，自动拉起同仓服务端
```

在 **设置 → 模型与供应商** 里配置服务商与 API Key（或用环境变量，见下方）。服务端由 Electron 主进程通过 stdio JSON-RPC 拉起，无需单独管理进程。

构建 Windows 安装包：

```powershell
cd desktop
pnpm run dist:win       # 图标 + 渲染层构建 + 服务端暂存 + NSIS
```

打包布局（捆绑服务端、node-pty 与 sherpa 运行时以 extraResources 分发、语音模型首次使用时按需下载）见 [`desktop/PACKAGING.md`](desktop/PACKAGING.md)。

### 终端 / Headless

```bash
pnpm install
pnpm dev                 # 交互式 TUI（无 Key 时首次启动走配置向导）
pnpm dev --demo          # 无需 API Key 的离线界面预览
pnpm dev "为 CLI 增加 --version 参数"             # 一次性交互任务
pnpm dev --print "解释 src/core/loop.ts"        # 纯文本输出
pnpm dev --json "列出 src 下的 TypeScript 文件"   # JSONL 事件流
pnpm dev --provider deepseek "重构鉴权模块"       # 指定供应商
pnpm dev --sessions                             # 查看历史会话
pnpm dev --resume <id> "继续完成剩余重构"         # 断点续跑
```

## 供应商与模型

内置预设：**DeepSeek**（默认；`deepseek-flash` 线上 id 对应 1214 后端，视觉与 Computer Use 已启用）、**LongCat**、**OpenAI**、**OpenRouter**、**SiliconFlow**、**Ollama**，以及任意 OpenAI 兼容端点（自定义配置持久化在 `~/.witness-harness/config.json`）。未知/自定义模型 id 原样发往线上；能查询的端点会用 `GET /models` 自动补全可选列表。

桌面端专属扩展**仅限本地**（不进安装包、不推 GitHub）：`~/.witness/plugins/` 或 `<工作区>/.harness/plugins/` 下的服务商插件可复用本机 Trae/WorkBuddy 登录态替代手填 Key；Markdown 技能（含可选的 PPT Master 技能）从相同位置加载。详见 [`desktop/PLUGINS.md`](desktop/PLUGINS.md)。

API Key：服务端从环境变量读取（`DEEPSEEK_API_KEY`、`LONGCAT_API_KEY`、`OPENAI_API_KEY` 等）；桌面端填入的 Key 经系统安全存储加密落盘（Electron `safeStorage`）——加密不可用时**绝不**明文存储。

关于 1214：直连 DeepSeek API（`https://api.deepseek.com`，模型 `deepseek-flash`）是官方保证的 1214 后端，视觉完整支持。网关路由（WorkBuddy/Trae 插件）供应哪个后端版本由网关决定；目录能力位自动降级（视觉/电脑操作标志未知时直通，由网关裁决）。

## 安全模型

审批全链路按作用域记忆——“始终允许”只覆盖其作用域命名的范围：

| 面 | 作用域 |
|---|---|
| bash | 简单单条命令对包管理器/VCS 用“程序+子命令”；复合、带引号、带危险 flag 或通用程序绑定整条规范化命令的摘要（`cmd:<hash>`）|
| run_script | 所有脚本均绑定“语言 + 代码 + 参数”哈希 |
| computer_* | 前台应用（如 `click:wechat.exe`）；helper 脚本放在 userData，每次执行前校验哈希 |
| browser eval / navigate | 脚本哈希 / 完整目标 URL 摘要（`navigate:file:<hash>`、`navigate:private:<hash>`）|
| MCP | `server/tool` |
| verification | 完整命令字符串 |

“始终允许”规则按规范化工作区分别存于 `~/.witness/approvals/<工作区哈希>.json`——既不写进仓库，也不在不同项目间共享——每条规则还记录原始审批文案，设置页可查看真正批准了什么。旧的全局 `approval-rules.json` 不再生效。

此外还有：工作区写入模式下的 deny-by-default 命令分类、只读模式严格白名单、`realpath` 围栏拦截符号链接逃逸、子进程凭据剥离、每个工具结果的秘密脱敏、内置浏览器的主进程网络层围栏（私网/环回/链路本地段、IPv6 映射/6to4/Teredo 形式、DNS 重绑定与重定向）、工作区 `.harness/mcp.json` 默认不信任（需显式信任该工作区）、Electron IPC 全通道 sender 校验、沙箱渲染进程与生产 CSP、关闭窗口默认缩到系统托盘后台运行（可随时从托盘或设置彻底退出）。Full Access 对多数面免提示，但凭据文件永不放行。

**注意：`workspace-write` 不是操作系统沙箱。** 文件工具做了路径围栏，但 `bash`、`run_script`、`computer_*` 仍以当前用户权限执行。需要真正的隔离边界时请显式启用 `HARNESS_SANDBOX=wsl2`（WSL2 不可用时回退到本机）。原始全量审核与残余风险见 [`AUDIT-2026-12-14.md`](AUDIT-2026-12-14.md)。

## 架构

```mermaid
flowchart LR
  UI[桌面 UI<br/>React + reducer] --> RA[RealAdapter<br/>传输 · 组装]
  RA -->|stdio JSON-RPC · NDJSON| SRV[Witness 服务端<br/>acp-adapter · LiveSession]
  SRV --> LOOP[AgentLoop<br/>流式 · 工具 · 重试 · 验证]
  LOOP --> SES[Session<br/>Append-Only JSONL]
  LOOP --> TOOLS[工具<br/>文件 · bash · run_script · 浏览器 · 电脑 · MCP]
  LOOP --> LLM[LLM 适配器<br/>DeepSeek · Trae · WorkBuddy]
  LOOP --> CK[影子 Git<br/>检查点]
  CLI[TUI / CLI<br/>src/cli.ts] --> LOOP
```

```text
src/                          # 服务端 + CLI/TUI
  core/
    types.ts                  事件/消息/工具/配置契约
    config.ts                 供应商预设与配置档案解析
    models.ts                 内置目录 + 能力位 + 在线发现
    session.ts                Append-Only JSONL 日志与 deriveMessages() 投影
    loop.ts                   AgentLoop：ReAct 回合、插话队列、路径锁批处理
    compression.ts            落盘 / 裁剪 / LLM 摘要三层压缩
    checkpoint.ts             影子 Git 快照与原子 /undo
    pathlock.ts               带祖先重叠检测的按路径读写锁队列
    subagent.ts               探索子代理 + 通用委托（ADR 0050）
    verification.ts           编辑后诊断与验证门禁
    prompt.ts                 有序且缓存稳定的系统提示段
    mcp.ts / skills.ts        stdio MCP 客户端 · Markdown 技能注册表
  llm/                        DeepSeek / Trae / WorkBuddy 流式适配器
  tools/                      文件系统、bash、run_script(PTC)、浏览器、
                              电脑操作、web、todo、子代理委托
  server/                     stdio JSON-RPC 服务、审批、终端、diff 服务、
                              插件/技能扩展
  cli.ts                      TUI、启动向导、REPL、--server 入口
desktop/                      # Electron 客户端（见 desktop/README.md）
  electron/                   主进程：窗口/托盘、浏览器视图、截图遮罩、SenseVoice worker
  src/                        React 界面：对话、终端、设置、设计令牌体系（生成 CSS）
docs/design/                  ADR 存档（0001–0050）
```

## 斜杠命令（TUI/CLI）

| 命令 | 说明 |
|---|---|
| `/model [id\|别名]` | 切换模型或自定义配置档案 |
| `/model add <别名> <baseURL> <modelId> [apiKey]` | 添加自定义 OpenAI 兼容端点 |
| `/models` | 从当前端点发现模型列表（`GET /models`）|
| `/config` | 重新运行 API Key 与供应商配置向导 |
| `/think [on\|off\|auto]` | 开关或设置自适应思考模式 |
| `/sandbox [on\|off\|ro]` | 在 `workspace-write` / `danger-full-access` / `read-only` 间切换 |
| `/compact [focus]` | 对早期对话历史做结构化摘要 |
| `/undo` | 把对话与工作区文件一同回滚到上一回合 |
| `/retry` | 重跑上一条失败的 prompt |
| `/skill` / `/mcp` | 查看或切换 Markdown 技能与 MCP 服务 |
| `/status` / `/help` | 查看 token 用量、上下文大小与完整命令参考 |

安全默认：项目 `AGENTS.md` 钩子（`verify_command` / `post_edit_command`）默认禁用，需设置 `HARNESS_ALLOW_PROJECT_HOOKS=1`；工作区 `.env` 只能设置表现类旋钮（沙箱模式、API Key、端点必须来自 CLI 参数、用户配置或安装根 `.env`）；工作区写入模式下未知 Shell 命令需确认；自定义端点须用 HTTPS（环回 HTTP 除外）且绝不继承其它供应商的 Key。

## 开发

```bash
# 服务端
pnpm run check     # tsc --noEmit
pnpm test          # 服务端 Vitest 套件
pnpm run build     # 编译到 dist/

# 桌面端
cd desktop
pnpm test                          # reducer / markdown / store 回归
pnpm run check:ui                  # 设计令牌 lint（字面量会让构建失败）
pnpm run tokens                    # 重新生成 src/styles/tokens.css
pnpm run dist:win                  # Windows 安装包（先 pnpm install）
```

设计决策以 ADR 形式存档于 [`docs/design/`](docs/design/)。评测运行器（`scripts/eval.ts`）可对种子用例做真实模型回归。

### 项目状态

持续开发中。框架内核、桌面客户端、Computer Use、内置浏览器、语音听写、截图、托盘模式与 1214 能力适配均已实现并有测试覆盖；安装包未签名（SmartScreen 可能提示），更新方式为手动覆盖拷贝 `release/win-unpacked`（见 PACKAGING）。已知残余风险见 [`AUDIT-2026-12-14.md`](AUDIT-2026-12-14.md)。

## 许可证

[MIT](LICENSE)
