# witness-harness

我自己的 agent harness，从 0 手写。TypeScript + Node 22，**LongCat-2.5（默认）+ DeepSeek 双 provider 可切换**，TUI 状态栏型界面（[ADR 0007](docs/design/0007-tui-statusbar.md)）。

> **设计原则**：凡是影响使用效果的决策都先讨论确认，见 [ADR 0001](docs/design/0001-decisions.md) · [0002](docs/design/0002-decisions.md) · [0003 验证记录](docs/design/0003-offline-verification.md) · [0004 双 provider](docs/design/0004-longcat-provider.md) · [0005 max_tokens](docs/design/0005-max-tokens.md) · [0008 PTC](docs/design/0008-ptc.md) · [0009 锁与插话](docs/design/0009-lock-and-steering.md) · [0010 长期记忆](docs/design/0010-long-term-memory.md) · [0011 默认工作区](docs/design/0011-default-workplace.md) · [0012 子进程环境安全](docs/design/0012-child-process-env-hygiene.md) · [0013 /undo 一致性回滚](docs/design/0013-undo-checkpoint.md) · [0014 失败处理与流畅度](docs/design/0014-failure-and-fluidity.md) · [0015 探索子 Agent](docs/design/0015-explore-subagent.md) · [0016 DeepSeek 全家桶 API](docs/design/0016-deepseek-app-api.md) · [0017 文件输入](docs/design/0017-file-input.md) · [0018 瑞士极简 TUI](docs/design/0018-swiss-minimal-tui.md) · [0019 欢迎页](docs/design/0019-welcome-screen.md) · [0020 HITL 确认](docs/design/0020-hitl-confirmation.md) · [0021 思考链折叠](docs/design/0021-thinking-auto-fold.md) · [0022 模型选择](docs/design/0022-model-catalog.md) · [0023 TUI 重绘与长任务可靠性](docs/design/0023-tui-repaint-and-reliability.md) · [0024 思考尾随与运行指示](docs/design/0024-thinking-tail-and-activity.md) · [0025 HITL 端到端覆盖](docs/design/0025-hitl-coverage.md) · [0026 评审缺陷核实与修复](docs/design/0026-review-fixes.md) · [0027 长任务连续性](docs/design/0027-long-task-continuity.md) · [0028 评审第二轮](docs/design/0028-review-round-2.md) · [0029 评审第三轮](docs/design/0029-review-round-3.md) · [0030 审批交互](docs/design/0030-hitl-ergonomics.md) · [0031 评审第五轮](docs/design/0031-review-round-5.md) · [0032 TUI 重影](docs/design/0032-tui-ghost-copy.md)。

## 快速开始

`.env` 里同时放两个 key，互不干扰（`.env` 已被 `.gitignore` 忽略，不会提交）：

```bash
# 1. 参照 .env.example 填好 .env
#    HARNESS_PROVIDER=longcat          # 默认龙猫
#    LONGCAT_API_KEY=ak_...
#    DEEPSEEK_API_KEY=sk-...

# 2. 龙猫（默认）
pnpm dev                                    # 交互 TUI（状态栏）
pnpm dev "给这个项目加一个 --version 输出"   # 一次性任务

# 3. DeepSeek
pnpm dev --provider deepseek "重构这个函数"
# 或 HARNESS_PROVIDER=deepseek pnpm dev "..."

# 4. headless（JSONL 事件流，可管道 / eval 回放）
pnpm dev --print "hi"
pnpm dev --json "列出 src 下的文件" | jq -c 'select(.type=="tool_end")'

# 5. 会话
pnpm dev --sessions
pnpm dev --resume <id> "继续上次没做完的部分"
```

> **默认工作区**（[ADR 0011](docs/design/0011-default-workplace.md)）：无论从哪个目录启动，witness 都在安装根 `.env` 的 `HARNESS_DEFAULT_CWD` 指向的目录干活；`.env` / `AGENTS.md` / 会话日志都落在该工作区。临时换目录用 `witness --cwd <路径>`。
>
> 交互模式（TUI 状态栏型）：`/model 切换模型` · `/think on|off 切换思考` · `/remember g|p <文本> 写长期记忆` · `/memory 查看记忆` · `/undo 撤销上一轮（对话+磁盘）` · `/retry 重试上次失败的指令` · `a` 让某条敏感命令本会话不再问 · `Ctrl+R 展开思维链` · `Ctrl+C 中断（连按两次退出）` · `/new 新会话` · `/help 看全部命令` · `/status 查看状态`

```bash
pnpm run build     # tsc -> dist/
pnpm run check     # tsc --noEmit
pnpm test          # vitest（311 个测试，不需要 API key）
```

## 第一期的形态

| 项 | DeepSeek | LongCat-2.5 |
|---|---|---|
| 模型 | **可选全系列**（[ADR 0022](docs/design/0022-model-catalog.md)）：`deepseek-flash`（V4.1-Flash-1017，默认）/ `deepseek-v4-pro` / `deepseek-chat` / `deepseek-reasoner` / 任意官方 ID | `LongCat-2.5`（1,048,576）/ 任意官方 ID |
| 工具 | **9** 个本地 + 服务端联网工具 | **9** 个（无联网端点） |
| `reasoning_effort` | ✅ low / high / max | ❌ 官方不生效，故不发送 |
| `thinking` / `reasoning_content` | ✅ 顶层字段、原样存日志并回传 | ✅ 完全同构 |
| 联网 | ✅ **服务端** `deepseek_web_search` / `deepseek_read_url`（模型自主搜索、深度思考多步搜、带引用） | ❌ 不注册（默认 `webMode=off`） |

共同部分：

| 项 | 值 |
|---|---|
| 工具 | read/write/edit/bash/**run_script(PTC)**/glob/grep/list_dir/todo_write（+ 联网见下） |
| 联网 | [ADR 0016](docs/design/0016-deepseek-app-api.md)：`HARNESS_WEB_MODE=builtin\|tools\|off`；builtin 用服务端工具，thinking 关闭时自动回退客户端 `web_search`/`web_fetch` |
| 文件输入 | [ADR 0017](docs/design/0017-file-input.md)：**把文件拖进终端**或粘贴路径/URL 即可附加；文本类文免费上传，PDF/Office/图片按页解析 |
| 权限 | `workspace-write` 三态 allow/ask/deny；敏感 bash / 危险脚本才问；静默 ≠ 批准 |
| 输出 | 交互 TUI（思维链按行数自动折叠，[ADR 0021](docs/design/0021-thinking-auto-fold.md)）+ `--json` headless + `--print` 纯文本 |
| 会话 | append-only JSONL 事件日志 + 投影；`--resume` / 崩溃恢复 / eval 回放 |
| 压缩 | 动态阈值 + 结果落盘 + 老结果头尾裁剪（暂不做 LLM 摘要） |
| 项目约定 | 启动读 `AGENTS.md` / `HARNESS.md`，压缩后重注入 |
| 死循环 | SHA-256 滑窗 10/5（抄 crush） |
| `max_tokens` | **不发送**，走 provider 默认（[ADR 0005](docs/design/0005-max-tokens.md)）；截断时明确提示 |
| Skills | `.harness/skills/*.md` 或 `~/.witness-harness/skills/*.md`；`/skill` 查看/激活 |
| MCP | `.harness/mcp.json` 配置 server；`/mcp` 查看状态；工具自动注册 |
| 多行输入 | `\` 续行 |
| TUI | [ADR 0018](docs/design/0018-swiss-minimal-tui.md)：瑞士排版极简 — **零 emoji、零封闭方框**、TrueColor 冷灰阶、左侧导轨 + 留白、inline diff、HITL 拦截块；`witness --demo` 离线预览 |
| 欢迎页 | [ADR 0019](docs/design/0019-welcome-screen.md)：启动即展示**真实能力清单**（工具数 / skills / MCP / 联网）+ 工作区 + 近期会话 + 常用命令；窄屏自动降级 |
| PTC | [ADR 0008](docs/design/0008-ptc.md)：`run_script` 直接跑 JS/Py 小脚本，批量编码省 80% 往返；危险特征继承 bash 审批 |
| 交互 UX | [ADR 0006](docs/design/0006-interaction-ux.md)：`/think on\|off` 切换思考、`a`=本会话允许该命令、Ctrl+C 一次中断/两次退出、Ctrl+R 展开思维链 |
| 稳定性 | [ADR 0009](docs/design/0009-lock-and-steering.md)：按路径读/写锁队列（并行不脏读）；运行中可实时插话，下一步生效 |
| 回滚 | [ADR 0013](docs/design/0013-undo-checkpoint.md)：`/undo` 用影子 Git 仓库让**对话与磁盘一起回退**到上一轮，不碰用户真实 git、工作区不产生 `.git` |
| 可靠性 | [ADR 0014](docs/design/0014-failure-and-fluidity.md)：**空闲超时自动中断**（默认 60s 无响应即 abort，不永久挂住）+ 失败分类与可操作建议 + 流式逐行刷新 |
| 子 Agent | [ADR 0015](docs/design/0015-explore-subagent.md)：`explore` 把读取密集的调研委派给**只读子 Agent**，独立上下文、只回结构化摘要，主上下文不被污染 |
| 长期记忆 | [ADR 0010](docs/design/0010-long-term-memory.md)：全局 `~/.witness-harness/AGENTS.md` + 项目 `AGENTS.md` 双级；`/remember` 写入需确认、`/memory` 查看 |

## 目录

```
src/
  core/
    types.ts        核心契约（事件 / 消息 / 工具 / 配置 / Provider）
    config.ts       .env -> Config；PROVIDERS 能力表（唯一差异真源）
    session.ts      事件日志 + deriveMessages() 投影（含 reasoning_content 原样回传）
    prompt.ts       system prompt 装配（稳定前缀在前，运行时信息在后）
    compression.ts  两层压缩 + 死循环检测
    loop.ts         AgentLoop：turn/step + 双队列 + 工具并发 + 崩溃恢复
  llm/deepseek.ts   通用 OpenAI 兼容流式 adapter（两 provider 共用）
  tools/            工具 + 路径约束 + 结果落盘/裁剪 + bash 分类
  cli.ts            交互 TUI / --json / --print / --resume / --sessions / --provider
test/
  core.test.ts        69 个单元测试（含 provider 切换、能力表、工具数、路径锁、双级记忆、默认工作区、环境安全、/undo）
  integration.test.ts 11 个端到端（真实 AgentLoop 打本地 mock SSE 服务器）
  cli.test.ts         4 个 CLI 端到端（独立进程 mock server）
  interactive.test.ts 24 个交互 TUI 端到端（含插话、记忆、/undo、/retry、HITL、/fold、/model）
  reliability.test.ts 10 个可靠性测试（失败分类、空闲超时看门狗、逐行刷新）
  subagent.test.ts     6 个探索子 Agent 测试（只读隔离、摘要解析）
  webmode.test.ts      8 个联网模式测试（builtin/tools/off、thinking 回退、元信息）
  files.test.ts        9 个文件输入测试（purpose 判定、file 块、拖拽识别/引号剥离）
  ui.test.ts          22 个 TUI 测试（无方框/无 emoji/无行尾空格、diff、HITL、wrap、折叠）
  welcome.test.ts      7 个欢迎页测试（真实状态渲染、空能力省略、窄屏降级不溢出）
docs/
  design/0001..0032   已确认决策与验证记录
  ARCHITECTURE-AND-ROADMAP.md     总架构与路线
  HARNESS-COMPARISON-AND-STACK.md 六个 harness 横向对比
  research/                       三份证据调研
```

## 当前状态

- ✅ 双 provider、核心契约、事件日志、投影、流式 adapter、工具、权限、压缩、死循环检测、AgentLoop、CLI
- ✅ **里程碑 P3/P2/P1**：路径读/写锁队列（[ADR 0009](docs/design/0009-lock-and-steering.md)）、运行中实时插话（[ADR 0009](docs/design/0009-lock-and-steering.md)）、`run_script` PTC 工具（[ADR 0008](docs/design/0008-ptc.md)）
- ✅ **`/undo` 一致性回滚**（[ADR 0013](docs/design/0013-undo-checkpoint.md)）：影子 Git 检查点，对话与工作区一起回退
- ✅ **HITL 确认块可操作**（[ADR 0020](docs/design/0020-hitl-confirmation.md)）：单键 `y`/`n`/`a`、方向键/Tab 选择、Enter 确认，空回答不再被误判为拒绝
- ✅ **全系列模型可选**（[ADR 0022](docs/design/0022-model-catalog.md)）：一把 key 下任意模型 ID 都能选，`/model <id>` / `/models` 动态发现 / `--model`，新模型无需改代码
- ✅ **思考链自动折叠**（[ADR 0021](docs/design/0021-thinking-auto-fold.md)）：按终端折行数超过 N 行（默认 6）自动收起，`/fold <n>`、`/fold off`、`--thinking-max-lines`、Ctrl+R 展开全文
- ✅ **TUI 重绘与长任务可靠性**（[ADR 0023](docs/design/0023-tui-repaint-and-reliability.md)）：滚动不再循环显示旧消息（终端行级重绘 + painter 拥有输入行 + 长转录分页）、上下文用 API 真实 `prompt_tokens`、表头运行计时、静默等待心跳、请求挂死看门狗、步数预算自动续跑「继续」
- ✅ **思考尾随 + 运行活动指示**（[ADR 0024](docs/design/0024-thinking-tail-and-activity.md)）：折叠窗口滚动跟随最新思考（「… N earlier lines」），运行中细线上 `●` 滑块往返扫动
- ✅ `pnpm test` **197/197**（含 painter 几何 10 项 + TTY 端到端 2 项 + 思考尾随/滑块 4 项）、`pnpm exec tsc --noEmit`、`pnpm run build` 全部通过
- ✅ **离线端到端**：mock SSE 覆盖流式 / 工具落盘 / `reasoning_content` 回传 / 35 步长任务不崩 / JSONL 可回放 / resume / 死循环检测 / usage 统计 / 中途插话
- ✅ **真实 API 端到端**（两个 provider，各跑最小请求 + 一次真实工具调用）：
  - DeepSeek `--print` 1.4s；带 `read_file` 工具调用 **2.5s** → `hello-from-harness`
  - LongCat `--print` 2.9s；带 `read_file` 工具调用 **5.5s** → `hello-from-harness`
  - 真实 thinking 流式、`reasoning_content` 回传、tool 消息带 `name`（LongCat 要求）全部验证
- ✅ 源码约 4100 行（超越初期 ≤2000 行目标，主要来自 MCP / Skills / 压缩 / 插话 / PTC 等后续特性）

### 真实调用暴露并修掉的 4 个缺陷
1. **tool_calls 的 `name` 为空**：adapter 返回扁平 `{id,name,arguments}`，却经过一个期望 OpenAI 嵌套形状的转换器 → `name:""` → LongCat 报 `Cannot resolve tool name for tool_call_id`。已改为直接构造，并给 tool 结果消息补 `name`（DeepSeek 忽略该字段）。
2. **环境变量改名导致 mock 测试打到生产 API**：`DEEPSEEK_BASE_URL` 被 `HARNESS_BASE_URL` 取代后测试失效。已保留向后兼容 + 通用变量优先 + 测试环境清空真实 key 三重防呆。
3. **从子目录运行读不到 `.env`**：dotenv 默认用 cwd。已改为从 harness 安装根读取。
4. **headless 运行不退出**：OpenAI SDK 的 keep-alive socket 让 `--print`/`--json` 在打印答案后仍挂住（实测 302s）。已让 headless 完成后显式 `process.exit(0)` → 5.5s 正常退出。

### 第三轮复审修复（5 项 + 1 项自查）
1. **MCP 工具名带 `/`** → DeepSeek 400 `Invalid 'tools[0].function.name'`。改为 `server__tool` + 非法字符净化。
2. **bash 全局替换 `;`** 会破坏 `python -c "a; b"` 引号内内容。改为引号感知的顶层 `;`→`&&`。
3. **usage 恒为 0**：真实原因不是缺 `stream_options`（实测两家不传也返回），而是 usage 挂在 `choices: []` 的收尾 chunk 上被 `if (!choice) continue` 跳过。已把读取提到 guard 之前。
4. **并行工具调用压缩孤儿**：截断点落在并行组中间会留下无主的 `role:"tool"`。改为按 assistant 整组遮蔽。
5. **headless 缺 skills/MCP**：抽 `initExtensions()` 双模式共用。
6. **（自查）`SkillRegistry.create()` 用 `require()`**：ESM 下运行时必崩。改用 `writeFileSync` 导入。

### 第四轮复审修复（2 个关键 + 3 个边界）
1. **`rl.pause()` 残留击穿 P2**：pause 后 stdin 不再被消费，插话要等 run 结束才被读到，
   而那时 `state.running` 已是 null → 插话变成新一轮 prompt，Live Steering 完全失效。
   已删除 pause/resume，并补**真实交互回归测试**（反向验证：恢复 pause 该测试立即失败）。
2. **`run_script` 的 `args` 静默丢弃**：schema 声明了但没拼进 argv。已修复 + 回归测试。
3. **pathlock 大小写**：Windows 大小写不敏感，`norm()` 补 `toLowerCase()`，否则同一文件可绕过互斥。
4. **转义引号**：`splitOnSeparators` 未识别 `\"`，`echo "a \"b; c\""` 会被误拆。已加 `\` 逃逸状态。
5. **Windows Python**：优先 `python`（venv/Anaconda 常见），ENOENT 时回退 `py`。

### 第五轮：临时文件可见性 + 提示词对齐
1. **`write_file` 新建文件无跟踪**：模型可能在工作区留下一性脚本。现于 run 结束 emit
   `files_created` 事件，TUI 打印「⚑ 本轮新建 N 个文件（未自动清理）」；**只提示，绝不自动删**。
2. **LongCat 提示词指向不存在的工具**：`supportsWebTools=false` 时仍写「用 web_search/web_fetch
   查证」。已按能力条件化，无 web 工具时改为「如实告知或用 bash 本地确认，不要写联网爬虫脚本」。

### 第六轮：子进程环境安全（实测漏洞）
- **API key 对模型可读**：`run_script` 的 `spawn` 未传 `env`、`bash` 显式 `...process.env`，
  导致 dotenv 注入的 `DEEPSEEK_API_KEY`/`LONGCAT_API_KEY` 全量进入子进程。探针实测
  `console.log(process.env)` 可直接读出。现用 [ADR 0012](docs/design/0012-child-process-env-hygiene.md)
  的双层防护：黑名单剥凭据（保留工具链）+ 输出遮罩（含流式 `onUpdate`）。

### 第七轮：/undo 一致性回滚（评审「上下文与磁盘失步」）
- 评审指出 Event Sourcing 只记对话、不记文件系统状态，只回滚对话会让模型上下文与
  真实工作区彻底失步。现用 [ADR 0013](docs/design/0013-undo-checkpoint.md) 的影子 Git
  仓库在每轮 `turn/start` 打快照，`/undo` **先还原磁盘、再遮蔽对话**（失败则两者都不动），
  append-only 日志不截断。真实 CLI 端到端验证：模型改文件 → `/undo` → 内容精确还原。

### 第八轮：失败处理与 TUI 流畅度
- **流式请求无空闲超时**（网络挂住即永久冻结 TUI）。现用
  [ADR 0014](docs/design/0014-failure-and-fluidity.md) 的看门狗：默认 60s 无 chunk 即
  abort 并真正断开连接；超时不重试（否则 4 分钟更难受）。实测 1.5s 配置下 4.9s 内中断。
- **失败无信息量**：原来只打 `[出错，详见上方]`。现按 8 类（鉴权/限流/网络/卡死/繁忙/
  请求错误/中断/未知）分类，每类给可操作建议；`--print` 走 stderr 不污染答案。
- **重试静默**：退避期间显示 `↻ 请求失败（HTTP 503），2.0s 后重试 1/3`。
- **流式憋一段**：`text_delta` 原来只在 `\n` 时 flush。现按句读/逗号/半屏宽度及时切分，
  中文长段落也能渐进输出（实测增长采样点 18 个）；心跳改为 `\r\x1b[2K` 单行原地重绘，无残影。
- **失败后一键重试**：失败提示追加 `· 输入 /retry`，`/retry` 用相同指令重跑，
  且**不重复插入 user 消息**（`resumeLastUserTurn`）；与 adapter 内部自动重试分层——
  503 等瞬时故障被自动消化，401 等不可重试错误才需要 `/retry`。

### 第九轮：只读探索子 Agent（Context Rot 治理）
- **脏探索撑爆主上下文**：宽泛排查（「为什么这个请求 403」）逼主 Agent 在自己上下文里
  翻几十个文件。现用 [ADR 0015](docs/design/0015-explore-subagent.md) 的 `explore` 工具：
  子 Agent 用**独立 Session + 物理只读工具集**（无 write/edit/run_script）搜完，
  只回结构化摘要。实测：子 Agent 跑 4 次请求读了多个大文件，主 Agent 只收到
  **304 字符**摘要且**不含任何文件内容**。
- 子 Agent **没有 `explore` 工具**（`allowSubagent: false`），结构上杜绝递归；
  只读 bash 拒绝非只读命令且**不走审批**（它没有用户可问）。

### 第十轮：接入 DeepSeek 全家桶应用 API（2026-11-13 发布）
- 官方把联网搜索/深度思考搜索/阅读链接/文件解析/内容安全/会话标题直接整合进 API，
  服务端执行。witness 现支持 `HARNESS_WEB_MODE=builtin|tools|off`：
  **DeepSeek 默认 builtin**（模型自主搜索，思考模式下可多步深度搜索并带引用），
  旧 `/v1/tools/*` 仍可用（tools 模式）。
- **实测发现文档没写的硬约束**：非思考模式下客户端 function 工具不能与服务端联网工具
  同请求（400）。已实现自动回退——thinking 关闭时改注册客户端 `web_search`/`web_fetch`
  并给一条警告，而不是让模型「想联网却无工具」。
- 新增：服务端搜索进度一行展示、`usage.server_tool_use` 计费透明、
  会话标题 `thread/title`、system prompt 注入当前日期/时区。

### 第十一轮：文件输入（拖拽 / 路径 / URL）
- 把文件**拖进终端**（终端会粘贴路径）或输入 URL 即自动附加，随下一条消息发送。
  文本/代码/表格走**免费** `user_data`，PDF/Office/图片走按页解析的 `text_recognition`。
- **实测逼出文档没写的格式**：Chat Completions 用 `{type:"file", file_id}`，
  而不是 Messages API 的 `{type:"document", source:{...}}`（后者 422）。
  另确认 `purpose` 字段必须在 `file` 之前、上传是同步阻塞（解析完才返回）。
- file 块**持久化进事件日志**，文档引用可回放/可审计。

### 第十二轮：瑞士排版极简 TUI 重构
- 按 Linear / Vercel / Claude Code 的终端美学重构视觉层，**三条铁律**：零 emoji、
  零封闭方框（保护拖选复制）、克制冷灰阶。拆成 `theme / state / ui / events` 四模块。
- 审计并清除了全部 emoji（`📎 🔍 📄 ⚑ ☑ ⚡ ◈ ▸`）与方框字符（`╭ ╮ ╰ ╯`）；
  代码块改用 `│` 单导轨。渲染按列宽右对齐、**不输出任何行尾空格**。
- 新增 `witness --demo`：离线回放「输入 → 思考折叠 → read → edit diff → confirm → 回复」，
  不调 API 即可看完整视觉效果。
- 顺带修掉一个真实工程问题：多个测试套件并行调用 `git`（/undo 影子仓库）会在 Windows
  争抢索引锁，产生"单独跑过、并发就挂"的假失败。加 `vitest.config.ts`
  （`fileParallelism: false`）后稳定 146/146。

### 第十三轮：欢迎页
- 启动页从「3 行横幅」升级为**能力清单**（[ADR 0019](docs/design/0019-welcome-screen.md)）：
  回答「我是什么 / 我能干什么 / 下一步」。工具数、skills、MCP、联网模式都读**真实状态**，
  空的行直接省略（不印 `none` 噪音），`web off` 改说 `unavailable for this model`。
- 实测修掉一个溢出：60 列时品牌行达 61 列，改为按 brand > model > permission > thinking
  优先级裁剪，现为 58 列。

### 第十四轮：HITL 确认的端到端覆盖
- 用户报「`[y] yes` 选不中」，截图时间戳早于 ADR 0020 的修复提交——症状已修，
  但复查发现 **TTY painter 的端到端测试里 0 个 HITL 用例**，等于没有证据说明它好了。
  新增 `hitl.test.ts`（7 条）：`y`/`n`/`a`/Enter/方向键/长命令折行/**会话内第二次确认**，
  全部走真实 painter 并读会话日志断言 `approval/decision`。
- 顺手修掉一处真实缺陷：tty 模式下 `askInteractive` 额外打印了一行按键说明，与
  `renderConfirm` 的 `›[y] yes [n] no [a] always` **重复**，且这行是裸 `output.write`
  直接写进画布中间、绕过 `drawRegion` 的行数记账——光标几何会失步，正是"看着像卡住"的观感来源。

## 已知小问题

- pnpm 12 会打印 `ERR_PNPM_IGNORED_BUILDS`（esbuild 构建脚本策略）。预编译二进制已就位，`tsx` / `vitest` / `tsc` 实测可用，不阻塞使用。
- LongCat 官方不支持 `reasoning_effort`，也不提供 Search/Fetch 端点；这两点已按 ADR 0004 处理，不是缺陷。

## 后续决策（到对应阶段前再讨论）

`--json` 字段版本 / `AGENTS.md` 多文件合并 / resume 的 CLI 形态 / 压缩后重注入内容 /
MCP / ACP / Web / 跨会话记忆 / 插件系统。
### 第十五轮：评审缺陷核实
- 收到一份第三方评审，逐条到代码里核实（[ADR 0026](docs/design/0026-review-fixes.md)）：
  **7 条属实并已修**，1 条误判，4 条属行为决策待讨论。
- 最严重的一条：工具执行**时序倒挂**——`runToolBatch` 先把所有 parallel 调用跑完
  再跑 serial，于是 `write_file` 后跟 `read_file` 时**读先于写**，读到旧数据。
  改为保留模型源顺序、只把连续的 parallel 合批。已加回归测试并**验证其在旧代码上失败**。
- `edit_file` 的 `text.replace(old, new)` 会解释 `new` 里的 `$&`/`$1`，改代码时静默
  破坏内容 → 改函数式替换。
- 撕裂闪烁：加 `\x1b[?2026h/l` 同步输出 + 流式 delta 合并到 ~33ms 一帧。
- 补 `resize` 监听（此前完全没有，拖窗口就会残留旧帧）。
- 修掉输入行为尾空格（破坏 Windows Terminal 拖选复制），这条是测试先抓到的。
- MCP 在 Windows 用 `taskkill /T /F` 树状终止；锁队列支持中断，避免废弃请求
  长期持锁卡住后续写操作。
### 第十六轮：长任务连续性
- 单轮纯文本不再直接终止（[ADR 0027](docs/design/0027-long-task-continuity.md)）：
  模型常把「我读完了，接下来创建两个组件…」当作独立一轮，工具调用放下一轮，
  旧代码在这里直接收工，体感是「做到一半突然闭嘴」。改为**自动续跑**，判据刻意
  收窄——只在本次已用过工具、且文本尾部是**未完成的宣告**时才续，最多 2 次。
  第一版只判「无工具调用」，结果每个正常收尾的对话都多烧两次请求，被
  `integration.test.ts` 抓住后补上语义判据。
- 流式看门狗 60s → 180s，空闲超时允许**一次**重试（180s × 4 = 12 分钟空等比
  直接失败更糟，所以只给一次）。
- 系统提示词不再逐条罗列工具：`tools` 数组已用 JSON Schema 表达过，重复描述
  白烧 2k~4k token，还诱导模型用 markdown 模拟调用。只留 schema 表达不了的行为约束。
- 补齐 `isWide()` 的杂项符号段（`⚠ ✅ ⚡`），此前算成 1 列导致光标偏 1 格。
### 第十七轮：评审第二轮（我认错一条）
- **推翻了自己上一轮的判断**（[ADR 0028](docs/design/0028-review-round-2.md)）：
  `surface/replace` 的时间线**确实倒置**。我此前说「按 seq 遍历所以不会」，
  实际混淆了「被遮蔽区间的 seq」和「事件自身的 seq」——事件是追加的，自己的
  seq 在末尾，于是摘要被投影到了所有后续轮次之后。已修，并加了 3 条在旧代码上
  全红的测试。
- `onResize` 顺序错了：先把 `aboveRows` 归零再擦屏，导致画家在残留旧帧下方整块
  重画，拖窗口就多一份重影。改为先用旧几何回退擦除、再归零重画。
- Windows 引号：`spawn(cmd.exe, [...])` 会让 Node 自行转义 argv，
  `node -e "console.log(1+1)"` **静默输出空、退出码 0**。改 `shell: true`。
- `CHCP=65001` 环境变量**完全无效**（实测字节一模一样）：chcp 是命令不是设置，
  且 cmd 不转码管道输出。中文系统代码页 936，改为按 UTF-8 优先、失败回退 GBK 解码。
  这条**不能**用端到端测试验证——代码页是进程级全局状态，vitest worker 里的字节
  和普通 node 不同，我最初那条测试在旧代码上也能通过，是假测试。改成纯函数测试。
- MCP 超时 10s → 60s 可配置；子 Agent 的 token 消耗终于折入父级账本。
