# Agent Harness 横向对比与你的 CLI 选型

> 目标：**用 TypeScript 做主语言，先做一个属于自己的 CLI harness**。
> 调研日期 2026-11-07。star / 下载量经 GitHub REST API 与 npm downloads API 实测；架构结论来自各项目 README、官方文档与本地 DSH 真实源码（287 包）。
> 详细证据：[DSH 架构解剖](research/dsh-architecture.md) · [Claude Code 与开源复刻](research/claude-code-and-prior-art.md) · [生态与技术栈](research/ecosystem-and-tech-stack.md) · [总架构与路线](ARCHITECTURE-AND-ROADMAP.md)

---

## 0. 一句话结论

**对"TS + 先做 CLI"，最该抄的是 `pi`（earendil-works/pi），不是 DSH、不是 openclaw、不是 hermes。**

- **pi** 是唯一一个"把 coding-agent CLI 拆成可复用 TS 库、且刻意保持小"的项目 —— `pi-ai`（多 provider）/ `pi-agent-core`（loop）/ `pi-tui`（终端 UI）/ `pi-coding-agent`（CLI）四层，官方定位就是 *"a minimal, extensible agent harness that you can make your own"*。**这正是你要做的事。**
- **DSH** 值得抄的是**数据模型**（事件溯源 session log + surface 投影 + 请求头/体分离），**不是它的覆盖面**（287 个包、5 个表面、Cordis 插件树）。
- **Claude Code** 值得抄的是**约束**（工具结果上限、失败裁剪、权限三态、前缀稳定），但它闭源（`license: none`），只能读行为不能抄码。
- **openclaw / hermes** 是**另一类产品**（个人助理 / 自我演化 agent，多渠道 Gateway），跟"coding CLI"不同构 —— 可以借鉴记忆与分发，但**不该作为你的架构蓝本**。
- **opencode** 是最干净的 client/server 分离参考，但 22,260 次提交 / 225k star 的体量对 solo 起步太大，适合当"以后长成什么样"的参照。

---

## 1. 六个项目速览（实测数据）

| 项目 | 语言 | Star | npm 周下载 | License | 产品定位 | 对你的相关度 |
|---|---|---:|---:|---|---|---|
| [openclaw/openclaw](https://github.com/openclaw/openclaw) | TS | 394,045 | **2,470,211** | MIT | 跨平台**个人助理**，20+ 聊天渠道 + 移动端 | ⭐⭐ 渠道/记忆可借鉴，架构不同构 |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | TS | 274,755 | — | MIT | **"Everything is a Plugin"** 平台，Web/CLI/ACP/SDK 五表面 | ⭐⭐⭐⭐⭐ 抄数据模型，别抄覆盖面 |
| [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | **Python** | 261,118 | — | MIT | **自我演化** agent（自建 skill / 长期记忆 / cron） | ⭐⭐ 语言不符，功能可远观 |
| [anomalyco/opencode](https://github.com/anomalyco/opencode) | TS | 224,993 | **605,991** | MIT | 开源 coding agent，client/server 分离 + 桌面端 | ⭐⭐⭐⭐ 抄分层，别抄体量 |
| [anthropics/claude-code](https://github.com/anthropics/claude-code) | TS | 154,775 | **13,612,394** | **none（闭源）** | 事实标准 CLI | ⭐⭐⭐⭐ 抄约束，不能抄码 |
| [earendil-works/pi](https://github.com/earendil-works/pi) | TS | 120,473 | **6,067,871** | MIT | **极简可扩展 harness 工具箱 + CLI** | ⭐⭐⭐⭐⭐ **最该抄** |

> **star 已失去信号价值**：openclaw 39.4 万 star，但 npm 周下载 247 万；Claude Code star 只有 15 万，周下载却有 **1361 万**（是 openclaw 的 5.5 倍）。**判断该不该参考，看下载量 + 代码结构，别看 star。**
>
> **一个有意思的事实**：openclaw 的 README 明确致谢 *"Special thanks to Mario Zechner for his support and for pi"* —— **openclaw 的底层就建在 pi 之上**。所以"抄 openclaw"和"抄 pi"在谱系上是同一条线，但 pi 才是那个小到能读懂的核。

---

## 2. 逐项目优缺点

### 2.1 pi —— 最该抄的模板（TS，MIT，120k★ / 607 万周下载）

**是什么**：一个 monorepo，把"coding agent"拆成 7 个可独立使用的包：

| 包 | 职责 |
|---|---|
| `@earendil-works/pi-ai` | 统一多 provider LLM API（OpenAI / Anthropic / Google…）+ 模型目录 |
| `@earendil-works/pi-agent-core` | **Agent loop**：事件流、工具调用、状态管理 |
| `@earendil-works/pi-tui` | 差分渲染的终端 UI 库 |
| `@earendil-works/pi-coding-agent` | 交互式 coding agent **CLI** |
| `@earendil-works/pi-durable` | 持久化 conversation / task / document runtime |
| `@earendil-works/chord` | 跨进程对象运行时（用于 RPC / 插件热重载） |
| `@earendil-works/pi-telemetry` | 供应商中立的 telemetry |

**优点（对从 0 起步的人几乎全是优点）**：

1. **切分最教科书**：`AgentMessage[] → transformContext() → convertToLlm() → Message[] → LLM`。`transformContext` 做裁剪/压缩、`convertToLlm` 过滤 UI-only 消息 —— **两层职责分离，比"一个 messages 数组"高一个档次，又没到 DSH 事件溯源那么重**。
2. **事件序列公开且可预期**：`agent_start → turn_start → message_start/update/end → tool_execution_start/update/end → turn_end → agent_end`。你照着做 TUI / `--json` / eval 回放就是同一套事件。
3. **loop 的关键钩子都留好了**：`beforeToolCall` / `afterToolCall` / `prepareRequest` / `finishTurn` / `transformContext`。`steer()` 与 `followUp()` 双队列 —— **对应 DSH 的 `next-step` / `next-turn` 双 inbox，但用几十行就实现了**。
4. **并行工具的分类很实用**：默认 `parallel`；某个工具标 `executionMode: "sequential"` 就让整批降级串行。**`withFileMutationQueue(path)` 按文件排队**，解决"两个并行 edit 读到同一份旧内容、后者覆盖前者"—— 这是真实会踩的坑，pi 直接给了答案。
5. **会话是树不是线**：`/tree` 导航、`/fork`、`/clone`、`session_before_compact` / `session_compact` 全套事件、session 格式有专门文档。**压缩是可扩展的**（`session_before_compact` 可取消 / 提供自定义摘要）。
6. **扩展是 TS 模块 + `jiti` 热重载**：`pi.registerTool()` / `pi.on("tool_call")` / `pi.registerCommand()` / `pi.registerProvider()` / `pi.registerMarkdownTransformer()`。文档 3367 行，覆盖面极全但**核心不复杂**。
7. **刻意不做 sub-agents 和 plan mode** —— 官方原话：*"Pi ships with powerful defaults but skips features like sub-agents and plan mode. Ask Pi to build what you want."* **这个克制正是你要学的。**
8. **headless / JSON / RPC / SDK 四种消费方式从一开始就有**：`print` 或 `json` 模式、RPC、`pi TypeScript SDK`。对应"core 是库不是进程"。
9. **供应链硬化值得抄**：`save-exact=true`、`min-release-age=2`、lockfile 是 ground truth、`--ignore-scripts` 安装、`npm audit signatures`。

**缺点 / 你要避开的**：

- ⚠️ **没有内置权限系统**。官方明说：*"Pi does not include a built-in permission system... runs with the permissions of the user and process that launched it"*，要边界就自己容器化（Gondolin / Docker / OpenShell）。→ **你的 harness 必须自己补 L0 approval policy**（好在只要一天）。
- ⚠️ **扩展 = 同一进程内任意代码**，官方警告 *"load extensions only from sources you trust"*。→ 你若做插件，早期只做 MCP，别做进程内扩展。
- ⚠️ `pi-durable` / `chord` 这两层已经开始变重，**MVP 不要抄**，先抄 `pi-ai` + `pi-agent-core` + 一个手写 TUI。
- ⚠️ 用 **TypeBox** 而非 Zod 做 schema（`Type.Object` / `Static`）。TypeBox 生态比 Zod 小；你可以换成 Zod，代价是失去它的静态类型推导便利。

---

### 2.2 DSH —— 抄数据模型，别抄覆盖面（TS，MIT，275k★）

本地有完整源码（287 个包，901 个 `lib/*.js` / 602,305 行产物 / 36.8 MB）。

**优点**：

- **事件溯源 session log 是全套里最值钱的设计**：append-only；模型可见历史是 `deriveMessages()` 的**投影**；`surfaceOp: 'append' | {op:'replace', startSeq, endSeq}` 让压缩/图片卸载/插件改写**只遮蔽不删除**。→ 压缩可审计、重试不分叉、崩溃可恢复、eval 可回放。
- **`request/header` 与 body 分离**：header 只记 config + tools、**不记 prompt**；prompt 变化走 `systemPromptUpdate: 'in-history'` 追加到缓存之后。直接决定 KV cache 命中率。
- **重试先落盘再退避**、**工具六段流水线 + guard 单调性**（拒绝不可被后续 listener 翻回）、**双 inbox 持久化**、**`never` 派发前确定性拒绝**。
- **三平台 sandbox 默认开启**（`dsh-base` 里 `workspace-write` + `ask`）：Linux bwrap/Landlock、macOS Seatbelt、Windows ACL restricted-token。`SANDBOX_UNAVAILABLE` fail closed、`full`/`partial` 如实上报。
- **官方最小树** `dsh-sdk-minimal/cordis.patch.yml` 只有 158 行 / 32 个 id，是"最少需要什么"的权威答案。

**缺点（对 solo 起步是致命的）**：

- ❌ **287 包 / 36.8 MB JS / Cordis DI 世界观**。它的插件系统（`inject` 门控、fiber 生命周期、`ctx.xxx` 注入、YAML 补丁树）是为了"五个表面共用一棵核心树"服务的 —— **你只做 CLI，这套全是净成本**。
- ❌ **agent 内核只占 4%**（约 1.6 MB），其余 96% 是产品（最大两个包是文档预览 UI 14.1 MB + 账号设置 5.2 MB）。**照着 DSH 的全貌做，你会把时间花在跟你目标无关的东西上。**
- ❌ 32 个 id 行沿 `peerDependencies` 展开实测是 **56 个包**（工具不是叶子：`dsh-tool-bash` 一家就拉出 agent/llm/sandbox/policy/system-prompt/approval/jobs）。**"最小"也是相对的。**
- ❌ `lib/*.js` 是 rollup 产物，不是可读源码；真正可读的设计在 README（566 文件 / 48,316 行）和 `.d.ts`（2,026 文件 / 112,397 行）。学习曲线在文档不在代码。

**结论**：**只读它的 `dsh-session` / `dsh-tools` / `dsh-agent-loop` 三个 README + 两个 `cordis.patch.yml`，把事件模型抄过来，然后合上。**

---

### 2.3 Claude Code —— 抄约束（TS，闭源，15.5 万★ / **1361 万**周下载）

**优点（全在"边界"上）**：

- **工具结果硬上限**：通用 25K token、Bash inline ~30K 字符、Glob 100 条。
- **成功结果落盘给路径，失败结果只给头尾摘录、不给路径** —— 最有设计感的一条：**失败信息应被裁剪而非转发**。
- **Edit 是字符串替换**（read-before-edit / 精确 match / 唯一性），不是 diff/patch。
- **权限三态** allow / ask / deny；**规则匹配故意不做自由文本子串**（`cd /tmp && rm` 可绕过 `Bash(command:rm *)`）。
- **hooks 三值退出码**（0 无裁决 / 2 阻断 / 其它非阻断噪音）= fail-open by default、fail-closed by explicit code。
- **子 agent 单向单次**（输入 prompt → 输出一条摘要），天然防递归。
- **前缀 cache 原则**：任何逐轮变化的状态不能进消息流前部。

**缺点**：

- ❌ **闭源**（`license: none`），`anthropics/claude-code` 仓库只有 issue 和 release，npm 包是压缩后的 JS。**只能读行为，不能抄实现**。
- ⚠️ **"92% 触发压缩"是错误传言**，实际阈值绑定模型 context limit（1M 模型约 96.7%）。
- ⚠️ 社区推断它**没有内置死循环检测**（未证实）→ 抄 crush 的 81 行 SHA-256 滑窗，别抄这里。
- ⚠️ 30+ hook 事件、五层压缩、延迟工具加载（ToolSearch）**都是多年演化出来的**，起步全抄 = 过度设计。

---

### 2.4 openclaw —— 另一类产品（TS，MIT，39.4 万★ / 247 万周下载）

**是什么**：**个人助理 + 多渠道 Gateway**，不是 coding CLI。README 原话：*"your assistant, on your devices, in your chats"* —— Discord / iMessage / Slack / Teams / Telegram / WhatsApp / 飞书 / QQ / 微信 等 20+ 渠道，加 macOS/iOS/Android/Windows 原生 app。

**架构**（[官方 Gateway architecture 文档](https://docs.openclaw.ai/concepts/architecture)）：

```
单个长驻 Gateway（daemon, WS 127.0.0.1:18789）
  ├─ 拥有所有 messaging surface（Baileys/grammY/Slack/Discord…）
  ├─ 类型化 WS API：{type:"req",id,method,params} / {type:"event",...}
  ├─ Control UI / CLI / TUI / web admin 都作为 client 连进来
  └─ Nodes（macOS/iOS/Android/headless）以 role:node 连入，声明 caps
```

**优点**：

- **信任边界写得极清楚**：*"trusted gateway, untrusted execution, policy enforced by code"*，入站消息一律视为不可信输入；DM 默认要配对审批。
- **状态/记忆/凭据全在本地**，默认不回传（只有每日版本检查，匿名统计 opt-in）。Foundation 治理、无付费层。
- **agent harness 是插件**（Claude / Codex / 本地模型可换）—— 这个"harness 可插拔"的思路很有价值。
- 文档体系惊人完整（Gateway / Agent runtime / Agent loop / Context engine / Session / Memory / Compaction / Multi-agent / Plugin SDK / 数据库 schema 版本契约…），**光目录就值得读一遍，简直是 harness 功能的百科清单**。
- pnpm workspace，Node 24.16+，`--allow-scripts=openclaw` 的生命周期脚本契约，供应链细节严谨。

**缺点（对"先做 CLI"）**：

- ❌ **它是 daemon + 多 client，不是单进程 CLI**。你若照抄，第一周就在调 WebSocket 协议序列化，而 core 还没跑通 —— **正是"先库后 server"要避免的反模式**。
- ❌ 13,340,543 KB 的仓库体积（含大量二进制/资源）、600+ contributors、功能面覆盖到会议/语音/节点设备 —— **复杂度是产品级的，跟你目标不同构**。
- ❌ 默认**工具在 host 上跑**，官方明说 *"Tools run on the host for the main session unless you configure sandboxing"*，要边界得自己配 Docker/容器。
- ❌ star 通胀最大受益者；架构参考价值中等（生态文档参考价值高）。

**能借鉴的**：信任边界表述、`SOUL.md` / `MEMORY.md` / `AGENTS.md` 这套持久人格与上下文文件、会话搜索与剪枝、配对审批。**放在 v1.5 之后，不是现在。**

---

### 2.5 hermes-agent —— 自我演化 agent（**Python**，MIT，26.1 万★）

**定位**：*"the only agent with a built-in learning loop"* —— 从经验里创建 skill、使用中自我改进、主动提醒自己沉淀知识、检索自己过去的对话、跨 session 建立用户模型。

**优点**：

- **闭环学习**：agent 自建 skill + 定期 nudge + FTS5 会话搜索 + LLM 摘要做跨 session 召回 + [Honcho](https://github.com/plastic-labs/honcho) dialectic 用户建模，兼容 [agentskills.io](https://agentskills.io/) 开放标准。
- **六种终端后端**：local / Docker / SSH / Modal / Daytona / Vercel Sandbox，serverless 空闲休眠几乎零成本。
- **内置 cron 调度**、自然语言定义日报/夜备/周审、投递到任意平台。
- **单 gateway 同时服务 Telegram / Discord / Slack / WhatsApp / Signal / CLI**，全 TUI（多行编辑、slash 补全、中断重定向、流式工具输出）。
- **40+ 工具 / toolset 系统**、子 agent 并行、写 Python 脚本通过 RPC 调工具把多步流水线压成零上下文成本的一轮。
- **研究向**：批量 trajectory 生成 + trajectory 压缩，用于训练下一代 tool-calling 模型。
- **能从 OpenClaw / Claude Code / Codex / Cursor 导入设置、记忆、技能**（`hermes import-agent`）。

**缺点（对你）**：

- ❌ **主语言是 Python**（安装器委托 Python 3.14 + `uv`）。你已经定了 TS → **不能作为实现蓝本**。
- ❌ **功能面是"长期伴跑的个人 agent"**，不是"在 repo 里干活的 coding CLI"。学习循环、用户建模、cron、多渠道，对 CLI MVP 全是过度设计。
- ❌ 复杂度极高（1,406,861 KB 仓库），且 Windows 安装要处理杀软误报 `uv.exe` 这类分发问题。
- ⚠️ 与 openclaw 高度同构（官方甚至写了 [OpenClaw and Hermes Agent](https://docs.openclaw.ai/start/why-openclaw/openclaw-and-hermes-agent) 对比页，hermes 提供从 openclaw  migrate 的路径）—— **这两个是同一赛道的竞品，别同时抄**。

**能借鉴的**：skill 自创建/自改进的思路（v2）、FTS5 会话检索（v1.5）、"写脚本经 RPC 调工具"≈ DSH 的 PTC / pi 的 codemode（**思路很值钱——已于里程碑 P1 落地为 `run_script`，见 [ADR 0008](design/0008-ptc.md)**）。

---

### 2.6 opencode —— 干净的分层参考（TS，MIT，22.5 万★ / 60.6 万周下载）

**优点**：`packages/` 下 server / client / sdk / protocol / tui / desktop / plugin 分离最干净；TUI 体验标杆；`build`/`plan`/`general` 三种 agent 用 `Tab` 切换（plan 只读 + bash 要审批）；MCP 连接池；TS 7.0.2；ACP 支持。

**缺点**：22,260 次提交、1,087 contributors、893 releases、83.6% TS + 11.9% MDX + 站点/控制台/desktop 全在仓里 —— **这是产品不是脚手架**。solo 起步照抄会被淹没。

**结论**：**当你 v1 要加 Web/桌面/IDE 时，再回来读它的 client/server 边界**（配合 [§3.1 的 "core 是库不是进程"](ARCHITECTURE-AND-ROADMAP.md)）。

---

## 3. 关键维度横向表

| 维度 | pi | DSH | Claude Code | openclaw | hermes | opencode |
|---|---|---|---|---|---|---|
| **主语言** | ✅ TS | ✅ TS | ✅ TS（闭源） | ✅ TS | ❌ Python | ✅ TS |
| **可否抄码** | ✅ MIT | ✅ MIT | ❌ none | ✅ MIT | ✅ MIT | ✅ MIT |
| **核心形态** | 库 + CLI | 插件平台 + 5 表面 | 单 CLI | daemon + 多渠道 | daemon + 学习循环 | client/server |
| **起步复杂度** | ⭐ 低 | ⭐⭐⭐⭐⭐ 极高 | — | ⭐⭐⭐⭐ 高 | ⭐⭐⭐⭐ 高 | ⭐⭐⭐⭐ 高 |
| **数据模型** | `AgentMessage[]` + 树会话 | **事件溯源 + surface 投影** | messages 数组（推断） | transcript + SQLite schema | session + FTS5 | Thread/Turn/Item |
| **压缩** | 可扩展事件 + 自定义摘要 | `surface/replace` 只遮蔽 | 多层（阈值动态） | 文档化的 compaction | `/compress` | 内建 |
| **多 provider** | ✅ `pi-ai` 统一层 | ✅ adapter 注册 | 仅 Anthropic | ✅ 插件式 | ✅ 300+ 模型 | ✅ |
| **权限/沙箱** | ❌ 无内置（要容器） | ✅✅ 三平台默认开启 | ✅ 三态 + hooks | ⚠️ 默认 host，需自配 | ✅ 容器隔离 | ✅ 预设 agent |
| **扩展机制** | TS 扩展 + jiti 热重载 | Cordis 插件树 + YAML | hooks / skills / MCP | Plugin SDK（很全） | 插件 + skill 自建 | plugin |
| **sub-agent** | ❌ 刻意不做 | ✅ spawn/fork/ACP/SDK | ✅ Task | ✅ 多 agent 路由 | ✅ 并行 | ✅ general |
| **headless/JSON** | ✅ print/json/RPC/SDK | ✅ headless 表面 | ✅ `-p` | ✅ CLI 自动化 | ✅ | ✅ |
| **TUI** | ✅ `pi-tui` 差分渲染 | ✅ web/CLI | ✅ Ink | ✅ TUI | ✅ 全 TUI | ✅ 标杆 |
| **适合当蓝本？** | **✅ 就是它** | 只抄 session 模型 | 只抄约束 | ❌ 不同构 | ❌ 语言+定位都不符 | v1 再看 |

---

## 4. 给你的具体方案：TS + CLI 第一期

### 4.1 抄谁、抄什么、不抄什么

```
┌── 骨架 / 分层 ────────────── 抄 pi ────────────────────────┐
│  LLM Provider 统一层    ← pi-ai 的思路（自写 ~200 行）      │
│  Agent loop + 事件流     ← pi-agent-core 的事件序列与钩子    │
│  core 是库，CLI 是消费者  ← pi 的 print/json/RPC/SDK 四模式  │
│  双队列 steer/followUp   ← pi（= DSH 双 inbox 的轻量版）    │
│  并行工具 + 文件突变队列  ← pi 的 executionMode + queue      │
└───────────────────────────────────────────────────────────┘
┌── 数据模型 ──────────────── 抄 DSH ───────────────────────┐
│  事件溯源 JSONL + 投影     ← dsh-session（append-only）      │
│  surface/replace 只遮蔽   ← 压缩/裁剪不删日志                │
│  request/header 不含 prompt ← 保 KV cache                   │
│  工具 started/result 两段式 ← 崩溃恢复                       │
└───────────────────────────────────────────────────────────┘
┌── 约束 ─────────────────── 抄 Claude Code ────────────────┐
│  25K token / bash 30K 字符 / glob 100 条                   │
│  成功落盘给路径、失败头尾摘录                               │
│  edit = str-replace（read-before-edit / 精确唯一）           │
│  权限三态；规则不做自由文本子串                             │
│  死循环检测 ← crush 的 81 行 SHA-256 滑窗                    │
└───────────────────────────────────────────────────────────┘
┌── v1.5 之后才看 ─────────────────────────────────────────┐
│  openclaw：信任边界 / AGENTS.md / 会话检索                  │
│  hermes：skill 自建 / FTS5 / RPC 脚本调工具                 │
│  opencode：client/server 分离 / ACP                         │
└───────────────────────────────────────────────────────────┘

❌ 现在不抄：Cordis DI、五表面插件树、多渠道 Gateway、
   自我演化学习循环、用户建模、cron、桌面端、30+ hooks
   （PTC 已提前落地为 `run_script`，见 ADR 0008；完整沙箱执行器仍推迟）
```

### 4.2 目录结构（比总路线图更贴近 pi 的切分）

```
llm-harness/
├── packages/
│   ├── llm/            # Provider 接口 + 流 + 重试 + token 计量（抄 pi-ai 思路）
│   ├── core/           # SessionLog + AgentLoop + ToolRuntime + ContextAssembler
│   ├── tools/          # 硬编码工具（9 个 + 联网 = 11）
│   └── tui/            # readline + ANSI（起步）→ Ink 面板（v1）
├── apps/
│   └── cli/            # 唯一消费者：交互式 + --json headless
└── docs/design/        # ADR：0001 事件模型 / 0002 权限策略
```

> **注意**：起步**不要真的开 monorepo**。`packages/` 只是目录划分，`package.json` 一个就够。DSH 的 287 包和 pi 的 7 包都是**长出来之后**才拆的。先用单包 + 目录分层，等真的要被外部 import 了再拆。

### 4.3 依赖清单（TS + Node 24，5 个运行时依赖）

```json
{
  "type": "module",
  "engines": { "node": ">=24" },
  "bin": { "harness": "./dist/cli.js" },
  "dependencies": {
    "openai": "7.53.0",
    "zod": "4.6.7",
    "picocolors": "1.1.1",
    "commander": "15.0.0",
    "dotenv": "18.0.9"
  },
  "optionalDependencies": { "node-pty": "1.1.0" },
  "devDependencies": {
    "typescript": "7.0.2",
    "tsx": "4.23.15",
    "vitest": "5.1.0",
    "@types/node": "24.x"
  }
}
```

**为什么不用 Vercel AI SDK / LangChain**：Codex、opencode、gemini-cli、claude-code、crush、pi **全都不用框架**。provider 特异字段（`reasoning_content`、thought signature）会被抽象掉；你要"控制每次模型调用的字节"，框架解决的是另一类问题。自写 ~200 行 Provider 接口 + `openai` SDK（覆盖国内 DeepSeek/Qwen/GLM/Moonshot/vLLM 的 OpenAI 兼容族）+ 后续一个 Anthropic adapter 就够。

### 4.4 四个"第一期就要做对"的决定

| # | 决定 | 理由 | 反例 |
|---|---|---|---|
| 1 | **事件日志 JSONL 是唯一真相** | resume / fork / 压缩可审计 / 崩溃恢复 / **eval 回放** / `tail -f` 排障，成本约 60 行 | 内存 `messages[]` 数组 → 崩溃全丢、压缩不可审计 |
| 2 | **`runTurn(): AsyncIterable<Event>` 且 core 不 import TUI** | 同一个事件流同时喂 TUI、`--json`、eval、以后的 Web/ACP | 一开始做 server / daemon → 两周调协议，core 还没跑通 |
| 3 | **`--json` headless 从第一天就有** | 一个开关同时给 CI、脚本化、eval、第三方 SDK；后期补很痛 | 后期再补要重构所有输出路径 |
| 4 | **L0 approval policy 三态 + 一次性授权** | pi 明确没有内置权限 → 你必须自己补；静默 ≠ 批准 | 靠 prompt 说"请不要删库" |

### 4.5 里程碑（对齐[总路线图](ARCHITECTURE-AND-ROADMAP.md)第 5 节）

| 阶段 | 目标 | 验收 |
|---|---|---|
| **第 1 周** | 100 行 bash-only loop，无抽象 | `harness "列出当前目录文件"` 跑通 |
| **第 2–4 周（MVP，≤2000 行）** | 事件日志 + 投影 + 8 工具 + 结果上限 + 权限 L0 + 双队列 + `--json` + started/result 两段式 + 死循环检测 + 压缩第 1/2 层 | ① 真实任务 30 轮不崩 ② Ctrl-C 后 `--resume` 继续且模型知道刚才发生什么 ③ JSONL 能 `jq`、能作 eval 回放 |
| **第 2–3 月（v1）** | `surface/replace` + LLM 摘要压缩 + 请求头/体分离 + 重试落盘 + 子 agent + `AGENTS.md` + MCP client + git worktree + vitest/promptfoo | 别人 5 分钟装好并完成真实任务 |
| **第 4–5 月（v1.5）** | **ACP server**（~3 天进 Zed + JetBrains）、Web (hono+SSE)、skill 目录、3 个 hooks、SQLite 索引 | 在 Zed 里选中你的 agent 能跑 |
| **v2** | 真沙箱（Docker / 远程 worker 三选一）、OTel、插件系统 | 有真实需求再做 |

---

## 5. 三个最常见的选错

| 选错 | 为什么诱人 | 实际后果 |
|---|---|---|
| **拿 DSH 当脚手架** | 本地有完整源码、275k star、设计最"正规" | 你会先花两周理解 Cordis 的 `inject`/fiber/YAML 补丁树，而它解决的是"五表面共用一棵树"——你只有 CLI。**抄它的 session 模型就够了。** |
| **拿 openclaw 当 CLI 模板** | star 最高、文档最全、TS、MIT | 它是 Gateway daemon + 20 渠道 + 移动节点。你第一周会去调 WebSocket 协议。**这是"先 server 后 core"的反模式。** |
| **先做插件系统 / 多 provider 注册表** | "以后要扩展" | pi 刻意不做 sub-agent 和 plan mode，DSH 的最小树 peer 闭包仍是 56 包。**功能面是长出来的，不是设计出来的。** 先做 2 个 provider、9 个硬编码工具。 |

---

## 6. 一句话收尾

> **用 pi 的骨架（库 + 事件流 + 双队列 + 可扩展钩子），装 DSH 的心脏（事件溯源 + 只遮蔽不删除的投影），套 Claude Code 的约束（结果上限 / 失败裁剪 / 权限三态），先只做一个 CLI。**
> openclaw 和 hermes 是"agent 长成产品之后"的样子 —— 等你的 CLI 真的有人用了，再回去读它们的 Gateway 与学习循环。

---

## 附：本次调研的数据来源

- GitHub REST API `api.github.com/repos/{owner}/{repo}`（star / language / license / size，2026-11-07 实测）
- npm downloads API `api.npmjs.org/downloads/point/last-week/{pkg}`（周下载，2026-11-07 实测）
- [pi README](https://github.com/earendil-works/pi) · [pi-agent-core 文档](https://github.com/earendil-works/pi/tree/main/packages/agent) · [pi extensions 文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
- [openclaw README](https://github.com/openclaw/openclaw) · [Gateway architecture](https://docs.openclaw.ai/concepts/architecture)
- [hermes-agent README](https://github.com/NousResearch/hermes-agent)
- [opencode README](https://github.com/anomalyco/opencode)
- 本地 DSH 完整源码：`C:\Users\liangyuan\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`（287 包）
- 本目录三份调研文档（见开头链接）
