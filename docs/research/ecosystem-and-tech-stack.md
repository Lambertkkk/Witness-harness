# Agent Harness 生态全景与技术栈选型（2026-11）

> 面向：**个人 / 小团队，在中国，从零自建 agent harness**。
> 目标不是"了解生态"，是**做一个决定**——所以全文收敛到第 4 节的 3 套可执行方案。

## 0. 数据说明（先读，否则会误读表格）

- **所有 star 数均为 2026-11-06 通过 GitHub REST API 实测**，非记忆值。调研中段 core API 触发 60/h 限流（`403`），其余仓库改用 search API（10/min，间隔 7–9 秒）分块补齐，故个别数字有 ±1 漂移。
- **star ≠ 使用量**。2026 年 star 已严重通胀：`openclaw/openclaw` 39.4 万，`vinta/awesome-python` 33.3 万（一个 awesome list），`obra/superpowers` 31.3 万（Shell 脚本仓库）。**判断库该不该用，看 npm/PyPI 下载量，别看 star。** 第 3 节因此全部附下载量。
- npm 周下载含 CI 与传递依赖，天然偏高（`ajv` 5.18 亿/周），**只看量级排序**。
- `license: none` 不是开源（如 `anthropics/claude-code`），只能读不能抄。`NOASSERTION` 需自查 LICENSE（`vercel/ai`、`mastra`、`crush`、`litellm` 多实际为 Apache-2.0）。

## 1. 生态全景

### 1.1 完整 Agent Harness / CLI Coding Agent

| 项目 | Stars | 语言 | License | 它到底是什么 |
|---|---:|---|---|---|
| [openclaw/openclaw](https://github.com/openclaw/openclaw) | 394,044 | TypeScript | MIT | 跨平台个人助理型 agent，star 通胀最大受益者；架构参考价值中等 |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | 274,709 | TypeScript | MIT | **"Everything is a Plugin"，cordis 底座**。中国生态最强标杆，架构最值得读 |
| [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) | 261,095 | Python | MIT | 长期运行 / 自我演化型 agent |
| [anomalyco/opencode](https://github.com/anomalyco/opencode) | 224,975 | TypeScript | MIT | **原 `sst/opencode`**。client/server 分离最干净，TUI 体验标杆 |
| [ultraworkers/claw-code](https://github.com/ultraworkers/claw-code) | 194,946 | Rust | MIT | 无人干预自维护的 Rust agent 实验体 |
| [anthropics/claude-code](https://github.com/anthropics/claude-code) | 154,769 | TypeScript | **none** | 事实标准。TS+Node 打包，Ink 做 TUI。**闭源** |
| [openai/codex](https://github.com/openai/codex) | 133,458 | **Rust** | Apache-2.0 | 单二进制 + 原生 sandbox + `app-server` JSON-RPC。**架构文档最完整** |
| [earendil-works/pi](https://github.com/earendil-works/pi) | 120,461 | TypeScript | MIT | **原 `badlogic/pi-mono`**。LLM API + loop + TUI + CLI，切分最教科书 |
| [google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli) | 108,752 | TypeScript | Apache-2.0 | 大厂 TS harness，MCP 支持完整 |
| [OpenHands/OpenHands](https://github.com/OpenHands/OpenHands) | 92,809 | TypeScript | MIT | **原 `All-Hands-AI/OpenHands`**。从 Python 全量重写到 TS |
| [ruvnet/ruflo](https://github.com/ruvnet/ruflo) | 81,052 | TypeScript | MIT | multi-agent swarm 导向 |
| [shareAI-lab/learn-claude-code](https://github.com/shareAI-lab/learn-claude-code) | 79,986 | Python | MIT | **"Bash is all you need"**，nano harness 从 0 到 1 |
| [cline/cline](https://github.com/cline/cline) | 71,396 | TypeScript | Apache-2.0 | VS Code 扩展型，IDE 内 agent 标杆 |
| [aaif-goose/goose](https://github.com/aaif-goose/goose) | 56,297 | **Rust** | Apache-2.0 | **原 `block/goose`，已迁入 AAIF** |
| [Aider-AI/aider](https://github.com/Aider-AI/aider) | 49,981 | Python | Apache-2.0 | repo-map + 精确编辑，非 agentic loop；价值在编辑策略 |
| [zhayujie/CowAgent](https://github.com/zhayujie/CowAgent) | 47,818 | Python | MIT | 中文生态个人助理 + harness，多通道 |
| [tinyhumansai/openhuman](https://github.com/tinyhumansai/openhuman) | 42,567 | Rust | GPL-3.0 | "500 agents on a $10 VPS"，资源占用导向 |
| [can1357/oh-my-pi](https://github.com/can1357/oh-my-pi) | 38,031 | TypeScript | MIT | pi 生态的 IDE 内分支 |
| [esengine/DeepSeek-Reasonix](https://github.com/esengine/DeepSeek-Reasonix) | 36,111 | **Go** | MIT | 中国团队 Go 版 coding agent，Go 单二进制路线实证 |
| [iOfficeAI/AionUi](https://github.com/iOfficeAI/AionUi) | 34,070 | TypeScript | Apache-2.0 | 20+ CLI agent 的统一 GUI 壳（Electron） |
| [QwenLM/qwen-code](https://github.com/QwenLM/qwen-code) | 29,048 | TypeScript | Apache-2.0 | 阿里 Qwen 官方 CLI，几乎照搬 gemini-cli |
| [charmbracelet/crush](https://github.com/charmbracelet/crush) | 28,980 | **Go** | NOASSERTION | Charm 团队 Go harness，Bubble Tea TUI 天花板 |
| [xai-org/grok-build](https://github.com/xai-org/grok-build) | 27,705 | Rust | Apache-2.0 | 全屏 + 鼠标交互 Rust TUI |
| [RooCodeInc/Roo-Code](https://github.com/RooCodeInc/Roo-Code) | 24,241 | TypeScript | Apache-2.0 | cline 分支演化，mode 系统 |
| [1jehuang/jcode](https://github.com/1jehuang/jcode) | 21,557 | Rust | MIT | 重 multi-agent 工作流 |
| [kortix-ai/CompanyOS](https://github.com/kortix-ai/CompanyOS) | 20,392 | TypeScript | NOASSERTION | **原 `kortix-ai/suna`**，multiplayer agent |
| [opencode-ai/opencode](https://github.com/opencode-ai/opencode) | 13,867 | Go | MIT | **Go 版前身，已被 TS 版取代**。证明 Go 可行但生态劣势真实 |
| [zai-org/ZCode](https://github.com/zai-org/ZCode) | 8,522 | TypeScript | Apache-2.0 | 智谱 GLM 官方 CLI |

**关键观察**：Top 20 里 **12 TS、4 Rust、2 Go、2 Python**。TS 是 harness 默认语言；Rust 是"大团队 + 分发即产品"的选择。

### 1.2 Agent 框架（library，不是 harness）

| 项目 | Stars | 语言 | License | 定位 |
|---|---:|---|---|---|
| [langchain-ai/langchain](https://github.com/langchain-ai/langchain) | 149,124 | Python | MIT | 应用层框架。**Top harness 零使用**，重要信号 |
| [microsoft/autogen](https://github.com/microsoft/autogen) | 61,732 | Python | CC-BY-4.0 | 多 agent 对话，正被 `agent-framework` 取代 |
| [crewAIInc/crewAI](https://github.com/crewAIInc/crewAI) | 60,571 | Python | MIT | 角色扮演式 multi-agent，面向业务自动化 |
| [langchain-ai/langgraph](https://github.com/langchain-ai/langgraph) | 44,566 | Python | MIT | **图状态机**。思想值得抄，依赖太重不值得引 |
| [agno-agi/agno](https://github.com/agno-agi/agno) | 43,082 | Python | Apache-2.0 | 高性能 agent 运行时 |
| [openai/openai-python](https://github.com/openai/openai-python) | 32,049 | Python | Apache-2.0 | 官方 SDK（框架层唯一真标准件） |
| [langchain-ai/deepagents](https://github.com/langchain-ai/deepagents) | 31,038 | Python | MIT | "batteries-included harness" |
| [openai/openai-agents-python](https://github.com/openai/openai-agents-python) | 30,530 | Python | MIT | 轻量 handoff 框架，最接近库形态的 harness |
| [huggingface/smolagents](https://github.com/huggingface/smolagents) | 30,231 | Python | Apache-2.0 | 代码即动作（CodeAgent），教学价值高 |
| [mastra-ai/mastra](https://github.com/mastra-ai/mastra) | 29,382 | TypeScript | NOASSERTION | TS 版 LangChain，workflow + agent + RAG |
| [vercel/ai](https://github.com/vercel/ai) | 27,780 | TypeScript | NOASSERTION | **AI SDK**，provider 抽象事实标准（见 3.1） |
| [google/adk-python](https://github.com/google/adk-python) | 22,125 | Python | Apache-2.0 | Google 官方 ADK |
| [openai/swarm](https://github.com/openai/swarm) | 22,111 | Python | MIT | **教学用，已停维护**，200 行讲清 handoff |
| [pydantic/pydantic-ai](https://github.com/pydantic/pydantic-ai) | 21,057 | Python | MIT | 类型安全最强 Python agent 库，DX 最好 |
| [microsoft/agent-framework](https://github.com/microsoft/agent-framework) | 14,562 | Python | MIT | autogen 继任者 |
| [strands-agents/harness-sdk](https://github.com/strands-agents/harness-sdk) | 9,065 | TypeScript | Apache-2.0 | **原 `sdk-python`**，AWS 出品，名字直叫 harness-sdk |
| [openai/openai-agents-js](https://github.com/openai/openai-agents-js) | 3,985 | TypeScript | MIT | JS 版 agents SDK |

**关键判断**：框架层 star 与 harness 层使用率**完全脱钩**。LangChain 14.9 万 star，但 Codex / opencode / gemini-cli / claude-code / crush / pi 一个都不用。**框架解决"搭应用"，harness 要"控制每次模型调用的字节"**——两类问题。

### 1.3 极简 / 教学 harness（**从零自建最该读的**）

| 项目 | Stars | 语言 | License | 教什么 |
|---|---:|---|---|---|
| [bojieli/ai-agent-book](https://github.com/bojieli/ai-agent-book) | 57,326 | Python | Apache-2.0 | 《深入理解 AI Agent》全书 + 分章代码，中文最系统 |
| [walkinglabs/learn-harness-engineering](https://github.com/walkinglabs/learn-harness-engineering) | 23,444 | TypeScript | MIT | **"harness engineering" 科普源头，TS 实现** |
| [anthropics/claude-quickstarts](https://github.com/anthropics/claude-quickstarts) | 19,120 | Python | MIT | 官方最小示例集 |
| [HKUDS/DeepCode](https://github.com/HKUDS/DeepCode) | 16,810 | Python | MIT | 学术向 agentic coding + loop engineering |
| [HKUDS/OpenHarness](https://github.com/HKUDS/OpenHarness) | 16,174 | Python | MIT | 明确叫 "Open Agent Harness" |
| [SWE-agent/mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent) | 9,191 | Python | MIT | **100 行，SWE-bench verified >74%**。极简主义核弹级证据 |
| [lintsinghua/claude-code-book](https://github.com/lintsinghua/claude-code-book) | 4,356 | Python | none | 《御舆：解码 Agent Harness》42 万字，Claude Code 架构拆解 |
| [BuilderIO/micro-agent](https://github.com/BuilderIO/micro-agent) | 4,333 | TypeScript | MIT | 最小 TS 实现，写测试 + 迭代 |
| [shareAI-lab/claw0](https://github.com/shareAI-lab/claw0) | 3,438 | Python | none | 从 0 学 OpenClaw |
| [MiniMax-AI/Mini-Agent](https://github.com/MiniMax-AI/Mini-Agent) | 3,069 | Python | MIT | 中国团队，最小但"production-grade"的单 agent |
| [rasbt/mini-coding-agent](https://github.com/rasbt/mini-coding-agent) | 1,224 | Python | Apache-2.0 | Raschka 的可读性优先实现 |
| [sanbuphy/nanoAgent](https://github.com/sanbuphy/nanoAgent) | 776 | Python | MIT | "能读 100 行 Python 就懂 agent" |
| [SqueezeAILab/TinyAgent](https://github.com/SqueezeAILab/TinyAgent) | 503 | Python | MIT | 端侧 function calling（EMNLP 2024） |

**本节最有价值的发现**：`mini-swe-agent` 100 行打到 74%，`learn-claude-code` 单 loop 拿到 8 万 star。**harness 的核心复杂度不在功能数量，在"上下文管理与工具结果处理"的细节密度。**

### 1.4 Rust / Go / 其他语言 harness

| 语言 | 项目 | Stars | 为什么选它 |
|---|---|---:|---|
| Rust | [openai/codex](https://github.com/openai/codex) | 133,458 | 单二进制 + 原生 sandbox（Seatbelt/Landlock）+ 内存安全 |
| Rust | [aaif-goose/goose](https://github.com/aaif-goose/goose) | 56,297 | 同上，且要嵌多种运行时 |
| Rust | [xai-org/grok-build](https://github.com/xai-org/grok-build) | 27,705 | 全屏 TUI 的帧率与输入延迟 |
| Rust | [1jehuang/jcode](https://github.com/1jehuang/jcode) | 21,557 | 重并发 multi-agent |
| Rust | [sigoden/aichat](https://github.com/sigoden/aichat) | 10,548 | 单二进制 CLI，跨平台零依赖 |
| Go | [esengine/DeepSeek-Reasonix](https://github.com/esengine/DeepSeek-Reasonix) | 36,111 | 单二进制 + goroutine 处理并发工具调用 |
| Go | [charmbracelet/crush](https://github.com/charmbracelet/crush) | 28,980 | Bubble Tea TUI + Go 分发 |
| Go | [opencode-ai/opencode](https://github.com/opencode-ai/opencode) | 13,867 | 已被 TS 版取代——Go 非不可行，但生态劣势真实 |
| Swift | [osaurus-ai/osaurus](https://github.com/osaurus-ai/osaurus) | 8,136 | 纯 macOS 原生 + 离线 |

### 1.5 中国生态（**重点**）

| 项目 | Stars | 语言 | 归属 | 价值 |
|---|---:|---|---|---|
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | 274,709 | TypeScript | DeepSeek | **最重要的参考对象**。TS + cordis，"Everything is a Plugin" |
| [QwenLM/qwen-code](https://github.com/QwenLM/qwen-code) | 29,048 | TypeScript | 阿里 | gemini-cli 的 Qwen 分支，证明"抄架构 + 换模型"可行 |
| [zhayujie/CowAgent](https://github.com/zhayujie/CowAgent) | 47,818 | Python | 个人 | 中文多通道助理 |
| [esengine/DeepSeek-Reasonix](https://github.com/esengine/DeepSeek-Reasonix) | 36,111 | Go | 个人/团队 | Go 单二进制路线 |
| [TencentCloud/TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) | 30,571 | TypeScript | 腾讯 | agent memory 中枢（**不是 harness**） |
| [MemTensor/MemOS](https://github.com/MemTensor/MemOS) | 12,301 | TypeScript | 上海交大系 | 自演化 memory OS |
| [bytedance/UI-TARS](https://github.com/bytedance/UI-TARS) | 11,683 | Python | 字节 | GUI agent（不同赛道，sandbox/视觉可参考） |
| [zai-org/ZCode](https://github.com/zai-org/ZCode) | 8,522 | TypeScript | 智谱 | GLM 官方 CLI |
| [modelscope/ms-agent](https://github.com/modelscope/ms-agent) | 4,423 | Python | 阿里 ModelScope | 轻量 agent 框架 |
| [MiniMax-AI/Mini-Agent](https://github.com/MiniMax-AI/Mini-Agent) | 3,069 | Python | MiniMax | 最小可读实现 |
| [agentuniverse-ai/agentUniverse](https://github.com/agentuniverse-ai/agentUniverse) | 2,429 | Python | 蚂蚁 | 多 agent 框架，工程化偏重 |
| [THUDM/AgentBench](https://github.com/THUDM/AgentBench) | 3,817 | Python | 清华 | 评测基准（**不是 harness**） |

**结构性特征**：
1. **harness 用 TS，framework 用 Python**——与全球一致，分化更彻底。
2. **模型厂商亲自下场做 CLI**（Qwen / 智谱 / DeepSeek）→ CLI harness 是模型的分发渠道 → **你的差异化不能是"又一个通用 CLI"**，只能是架构、垂直场景或协作体验。
3. **国内模型 API 基本 OpenAI 兼容**（DeepSeek/Qwen/GLM/Moonshot/阶跃/vLLM 自建）→ **一个 OpenAI 适配器覆盖 90% 国内模型**。这是 4.3 里"只做 2 个 provider"能成立的根本原因。

### 1.6 关键基础设施库

| 项目 | Stars | 语言 | 下载量 | 用途 |
|---|---:|---|---|---|
| [colinhacks/zod](https://github.com/colinhacks/zod) | 44,271 | TS | 4.53 亿/周 | schema + 类型推导 |
| [expressjs/express](https://github.com/expressjs/express) | 69,575 | JS | 1.96 亿/周 | 老牌 HTTP（legacy） |
| [charmbracelet/bubbletea](https://github.com/charmbracelet/bubbletea) | 45,624 | Go | — | Go TUI 标准 |
| [vadimdemedes/ink](https://github.com/vadimdemedes/ink) | 40,237 | TS | 9,818 万/周 | React for CLI |
| [Textualize/textual](https://github.com/Textualize/textual) | 37,601 | Python | — | Python TUI |
| [fastify/fastify](https://github.com/fastify/fastify) | 37,366 | JS | 2,228 万/周 | 高性能 HTTP |
| [honojs/hono](https://github.com/honojs/hono) | 32,843 | TS | 1.03 亿/周 | 超轻量、全运行时 HTTP |
| [ratatui/ratatui](https://github.com/ratatui/ratatui) | 23,174 | Rust | — | Rust TUI |
| [sinclairzx81/typebox](https://github.com/sinclairzx81/typebox) | 7,027 | TS | 1.63 亿/周 | JSON-Schema 原生类型 |
| [WiseLibs/better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | 7,547 | JS | 1,606 万/周 | 同步 SQLite |
| [cordiverse/cordis](https://github.com/cordiverse/cordis) | 9,719 | TS | — | **DeepSeek Harness 插件/DI 底座** |
| [modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk) | 13,720 | TS | 8,807 万/周 | MCP |
| [modelcontextprotocol/python-sdk](https://github.com/modelcontextprotocol/python-sdk) | 24,780 | Python | — | MCP |
| [promptfoo/promptfoo](https://github.com/promptfoo/promptfoo) | 26,905 | TS | — | LLM eval |
| [langfuse/langfuse](https://github.com/langfuse/langfuse) | 37,101 | TS | — | tracing/observability |
| [UKGovernmentBEIS/inspect_ai](https://github.com/UKGovernmentBEIS/inspect_ai) | 3,189 | Python | 290 万/月 | 英国 AISI 严格 eval |
| [agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol) | 4,587 | Rust | — | **ACP 协议** |
| [a2aproject/A2A](https://github.com/a2aproject/A2A) | 26,438 | Shell | — | Google agent-to-agent |

### 1.7 三个必须知道的结构性事实

**事实一：2026 年发生大量仓库迁移/改名，按旧路径查会 404。**

| 你记得的路径 | 实际现在 | 影响 |
|---|---|---|
| `sst/opencode` | `anomalyco/opencode` | 22.5 万 star |
| `block/goose` | `aaif-goose/goose`（迁入 AAIF） | 协议治理基金会化 |
| `All-Hands-AI/OpenHands` | `OpenHands/OpenHands` | 从 Python 重写为 TS |
| `badlogic/pi-mono` | `earendil-works/pi` | 12 万 star |
| `kortix-ai/suna` | `kortix-ai/CompanyOS` | 定位转向 |
| `geekan/MetaGPT` | `FoundationAgents/MetaGPT` | — |
| `Agno-AGI/agno` | `agno-agi/agno` | — |
| `strands-agents/sdk-python` | `strands-agents/harness-sdk`（TS） | 官方转 TS |
| `sourcegraph/amp` | **404（已闭源）** | 商业 harness 闭源化 |

**含义**：这个领域在快速组织化，且 **"harness-sdk" 已成正式品类名**（AWS strands 直接改名）。

**事实二：star 通胀让 star 失去信号价值。** 39.4 万 star 的 openclaw、33.3 万 star 的 awesome-python 说明 star 已是营销指标。**第 3 节所有库决策基于下载量 + 代码质量。**

**事实三：中国团队在这个赛道不缺位。** DeepSeek Harness 27.5 万 star 是全生态前四。**你不需要从零发明，你需要读懂最好的那个，然后做一个不同的。**

## 2. 语言选型的真实权衡

| 语言 | Top20 中数量 | 分发形态 | 冷启动 | 代表 |
|---|---|---|---|---|
| TypeScript | 12 | npm / 单二进制（bun compile, Node SEA） | 150–350ms | opencode, gemini-cli, pi, deepseek-harness, claude-code |
| Rust | 4 | 静态单二进制（~10–20MB） | 5–20ms | codex, goose, grok-build |
| Go | 3 | 静态单二进制（~15MB） | 10–30ms | crush, DeepSeek-Reasonix |
| Python | 3 | pip / uv / PyInstaller | 200–600ms | aider, learn-claude-code, OpenHands（旧版） |

### 2.1 TypeScript：默认答案，但要知道你在买什么
**为什么赢**：LLM SDK 质量 TS 侧最好（`@anthropic-ai/sdk` 6,652 万/周、`openai` 5,654 万/周、`ai` 4,487 万/周），**流式与 tool-call 的类型定义最完整**；JSON Schema 是 TS 母语；一个语言覆盖 TUI / Web / Electron / 服务端。

**必须接受的代价（具体到可操作层面）**：

1. **`node-pty` 是最大的坑。** `node-pty@1.1.0` 的 install script 是 `node scripts/prebuild.js || node-gyp rebuild`——**prebuild 缺失就现场编译**，Windows 需 VS Build Tools + Python，用户 `npm i` 直接失败；Electron 里还要 `@electron/rebuild` 匹配 ABI。**对策：v1 不依赖 PTY。** agent 执行的命令 95% 非交互，用 `child_process.spawn` + pipe 就够；只有 REPL/交互式会话才需要，把它做成可选依赖。
2. **ESM/CJS 撕裂。** `node-pty`、`better-sqlite3` 是 CJS。选 `"type":"module"` + `moduleResolution: NodeNext`，用 `tsup`/`esbuild` 打包，**native 模块标 `--external`**。把 native 打进 bundle，`require()` 动态解析 `.node` 必崩。
3. **单二进制分发不免费。** `bun build --compile` 最省事但有 native 模块要小心；Node SEA 仍偏实验。**差异化不是"单文件下载"就先老实发 npm 包。**
4. **Windows 特有**：无 bash（探测 pwsh/cmd/git-bash）、无 `SIGTERM`（用 `taskkill /T`）、文件锁导致删不掉目录、`chmod` 是空操作、路径大小写不敏感、CRLF。**这些会占你 Windows 适配 80% 的工作量。**
5. **Ink 的 repaint 成本**（见 3.2）——不要指望它做全屏。

**结论：TS 的坑都是"已知且有对策"的坑；Rust 的坑是"你要重写整个生态"的坑。这是选 TS 的根本理由。**

### 2.2 Python：LLM 侧最强，分发侧最弱

**优势**：`litellm` 9,223 万/月（覆盖 100+ provider，**Python 独有杀手级资产**）、`pydantic` 8.42 亿/月、`pydantic-ai` DX 极佳、`inspect_ai` 是唯一严肃的 agent eval 框架。

**代价**：
1. **分发是死穴。** PyInstaller/Nuitka 打包带 native 依赖（`tiktoken`/`pydantic-core`/`httpx`）体积大且易碎；`pip install` 在 Windows 上遇到需编译的 wheel 就是灾难。**`uv` 是 2026 年唯一正确答案**（`uv tool install`），但它要求用户装 uv。
2. **asyncio 混用**。SDK 同时提供 sync/async，混用产生 `coroutine was never awaited` 这类静默 bug。**async 一路到底，用 `anyio` 而非裸 asyncio**（还能支持 trio 后端）。
3. **TUI 弱**。`Textual` 37,601★ 但启动 80–150ms 且 CSS 体系陌生；真正该用 `prompt_toolkit@3.0.53`（IPython 底座）。
4. **GIL 不是问题**——agent 是 IO-bound。别被这条劝退。

**结论：Python/ML 背景完全可行，但把"分发"当一等公民提前解决（直接上 `uv`）。**

### 2.3 Rust：只在大团队 + 分发即产品时正确

**优势**：codex 5–20ms 启动、单二进制、原生 sandbox 集成（Seatbelt/Landlock 是 C API，Rust 最顺）、内存安全对"执行模型生成的代码"有实际价值。

**代价（对 solo 团队致命）**：
1. **开发速度 1/3 ~ 1/5**。agent loop 是大量 `async` + 流式状态机 + 字符串拼接，正是 borrow checker 最难受的形态。你会花两周和 `Pin<Box<dyn Stream>>` 搏斗。
2. **LLM SDK 生态薄**。没有官方 Anthropic/OpenAI Rust SDK 达到 TS/Python 水准，要自己 `reqwest` + 手写 SSE 解析 + 手写 tool-call 增量 JSON 拼装。**这部分在 TS 是 0 行，在 Rust 是 500 行 + 一堆边界 bug。**
3. **TUI 要自己写**（`ratatui` 是 immediate mode，状态管理全归你）。
4. **改一次 prompt 编译 40 秒**——而 harness 开发 80% 时间在调 prompt 和工具描述。**最劝退的一条。**

**结论：Rust 是"卖点是单二进制 + 零依赖 + 强隔离"时的选择（codex/goose 正是这个定位）。solo v1 不要选。**

### 2.4 Go：被低估的第三选项

**优势**：编译 1–2 秒（比 Rust 快一个数量级）、静态单二进制、`goroutine` 天然适合并发工具调用、**Bubble Tea 是全生态最好的 TUI 框架**（45,624★，Elm 架构，`crush` 已验证）。

**代价**：JSON Schema / 类型推导弱（tool 定义要手写 struct tag 或 `map[string]any`）；LLM SDK 生态最薄（OpenAI 官方 Go SDK 可用，Anthropic 要自己写）；`crush` license 是 NOASSERTION 需自查。

**结论：Go 团队选 Go 是真实可行的第二选择（4.1 评分仅次于 TS）。`DeepSeek-Reasonix` 36,111★ 证明中国团队能用 Go 做成。**

## 3. 关键库逐一评估

### 3.1 LLM 访问层（**最重要的一个决定**）

**harness 对 SDK 的真实需求**（比 Web 应用苛刻得多）：流式 delta（含 `reasoning_content` / thinking blocks，**不能丢**）、tool-call **增量 JSON 拼装**、prompt cache 断点（Anthropic `cache_control` / OpenAI 隐式缓存）、本地 token 计数（`tiktoken`，不额外发请求）、精确 `abort` 语义、429/5xx 退避重试、原始响应透传（debug 要看真发了什么）。

| 方案 | 下载量 | 优点 | 缺点 | 判决 |
|---|---|---|---|---|
| **`openai` SDK 直连** | 5,654 万/周 | 国内 90% 模型兼容；原始响应可控；零抽象税 | Anthropic 需另一个 SDK | ✅ **主选** |
| **`@anthropic-ai/sdk`** | 6,652 万/周 | thinking blocks 一等公民；`cache_control` 原生 | 仅 Anthropic | ✅ **第二适配器** |
| **Vercel AI SDK `ai@7.0.163`** | 4,487 万/周 | provider 抽象最好；`streamText`/`generateObject` 极省事；peer `zod ^3.25\|\|^4.1.8` | **抽象会隐藏 provider 特异字段**（DeepSeek `reasoning_content`、Gemini thought signature 要走 `providerOptions` 绕）；v7 迭代快 | ⚠️ 想"20 个 provider 都支持"才用 |
| **LiteLLM** | 9,223 万/月 | 100+ provider 统一成 OpenAI 格式；可做**独立 proxy** | Python；多一层网络；proxy 是单点 | ✅ **推荐的"旁路"用法** |
| **LangChain** | 149,124★ | 生态大 | **Top harness 零使用**；抽象厚重、debug 困难 | ❌ 不用 |

**明确建议**：自己写 ~200 行 Provider 接口（不引框架）——
`OpenAICompatibleProvider`（覆盖 DeepSeek/Qwen/GLM/Moonshot/vLLM/OpenAI）+ `AnthropicProvider`（thinking + cache_control）。可选：跑一个 LiteLLM proxy 作为"实验性 provider"旁路，**而不是塞进主链路**。

**为什么不用 AI SDK**：harness 的核心竞争力在"对模型输出的极致控制"，AI SDK 的价值在"抹平差异"。**当你要抹平的恰好是你的差异化（reasoning token、cache 复用、tool 增量解析），抽象就是负资产。** 但若产品定位是"支持所有 provider 的通用 harness"，它就是正资产——**这是产品定位问题，不是技术问题。**

**为什么不用 LangChain**：Codex、opencode、gemini-cli、claude-code、crush、pi 全部不用。这不是巧合。

### 3.2 终端 UI

| 方案 | Stars | 下载量 | 适合 | 不适合 |
|---|---:|---|---|---|
| **`@clack/prompts@1.8.1`** | — | 4,212 万/周 | 提问、选择、确认 | 流式输出、动态面板 |
| **`readline` + 手写 ANSI** | 内置 | — | **流式 token + 保留 scrollback** | 复杂交互 |
| **`ink@8.0.0`** | 40,237 | 9,818 万/周 | 交互面板、进度、diff 视图 | 全屏、长会话滚动 |
| **Bubble Tea** | 45,624 | — | Go 全屏 TUI 最佳解 | 非 Go |
| **Ratatui** | 23,174 | — | Rust 高性能 TUI | 非 Rust |
| **`prompt_toolkit@3.0.53`** | — | — | Python 全屏 + 补全（IPython 底座） | 非 Python |
| **Textual** | 37,601 | — | Python 富 UI | 启动慢、重 |

**Ink 的具体限制**：`ink@8.0.0` peer 依赖 `react >= 19.3.0`，内部 `react-reconciler` + `yoga-layout`（WASM 布局）。**每次状态变化重算整棵树 layout，中等复杂度 UI 一帧 16–30ms**。**默认不保留 scrollback**（alt-buffer 全屏更彻底丢失）——对 coding agent 致命，用户要能往上翻。**对策：混合架构**——流式输出走普通 stdout（保留 scrollback），只在"需要交互选择"时短暂进 Ink 渲染区。Claude Code 实际就是这么权衡的。**建议 v1 用 `readline`/`@clack/prompts` + 手写 ANSI（<100 行）**，有明确"面板"需求再引 Ink 且只用于面板。**绝不自研 TUI 框架。**

### 3.3 Web UI

| 层 | 选择 | 理由 |
|---|---|---|
| **服务端** | **`hono@4.13.16`**（32,843★，1.03 亿/周，~14kb） | 零依赖、全运行时、`hono/streaming` 原生 SSE、中间件清晰。**Express 是 legacy（异步差），Fastify 过重** |
| **前端** | **React 19.3 + Vite 8**（Vite 83,779★） | 生态最大；Solid 36,269★ 更快但生态小；Svelte 88,591★ 适合小页面但团队熟悉度低 |
| **不要 Next.js** | 143,366★ | 本地 harness 的 Web UI 是 SPA + 一条 SSE，Next 的 SSR/RSC/serverless 假设全是负担 |
| **传输** | **SSE 下行 + POST 上行** | 单向流式用 SSE：自动重连、走普通 HTTP、**能穿国内各种代理/CDN**。WebSocket 只在需要"服务端主动推审批请求"时加 |
| **不要** | WebSocket-only | 你会在代理后面浪费两天 |

**架构建议**：`core` 是纯库，`hono` 只是薄壳，`React` 只是消费 SSE 的视图。**三层不要互相 import。**

### 3.4 Schema / 校验

**核心事实：LLM 的 tool 定义在传输层就是 JSON Schema。** 真正的问题是"你的 TS 类型如何无损变成 JSON Schema"。

| 方案 | Stars | 下载量 | 评价 |
|---|---:|---|---|
| **`zod@4.6.7`** | 44,271 | 4.53 亿/周 | v4 内置 `z.toJSONSchema()`，DX 最好，生态最大 | ✅ **主选** |
| **`@sinclair/typebox@0.34.52`** | 7,027 | 1.63 亿/周 | **JSON-Schema 原生**，零转换、`ajv` 直校验、性能最好 | ✅ **动态 schema 场景** |
| **`ajv@8.20.0`** | — | 5.18 亿/周 | 最快 JSON Schema 校验器 | ✅ **校验 MCP 外部 schema** |
| **Pydantic 2.14.3** | — | 8.42 亿/月 | Python 侧无可替代 | ✅ Python |

**组合用法（本节最有价值的结论）**：自己的工具定义用 **Zod 4**；**MCP server 返回的 schema 用 `ajv` 校验**——那是外部不可信 JSON Schema，不能假设能转 Zod；只有"运行时动态构造/改写 schema"（加 `$ref`、schema 压缩）才上 TypeBox。**反面：不要同时用 Zod 和 TypeBox 表达同一批工具（两份真相 = 长期 bug 源）。**

### 3.5 Sandbox（**2026 年最大的坑**）

**残酷现实：跨平台 sandbox 在 2026 年没有标准方案。**

| 平台 | 机制 | 现状 |
|---|---|---|
| macOS | Seatbelt (`sandbox-exec`) | 可用，API 稳定，官方标 deprecate 但仍在用 |
| Linux | `bubblewrap` / `Landlock` | 可用，bwrap 需装、Landlock 需 kernel ≥5.13 |
| **Windows** | AppContainer / ACL / Job Object | **无等价物**。AppContainer 要 UWP 打包，ACL 手工设易漏，Job Object 只管进程不管文件 |
| 跨平台 | Docker | 需用户装 Docker Desktop，Windows 还要 WSL2 后端 |
| 强隔离 | Firecracker microVM | 需 KVM，Windows 不可用 |
| WASM | wasmtime / Pyodide | 只能跑纯计算，跑不了 `npm install` / `git` |

**`@anthropic-ai/sandbox-runtime@0.0.81`**（83 万/周）：**仅 mac+linux，Windows 不支持，仍是 0.0.x（API 会变）**。可作 mac/linux 的 L2 选项，**不能作架构基础**。

**明确的三层策略（不要自建）**：

- **L0 Approval Policy（必做，1 天）**：命令 allow/deny 规则（glob + 正则）+ 危险操作弹确认（`accept`/`acceptForSession`/`decline`/`cancel`）。直接抄 codex 的词汇：`readOnly` / `workspaceWrite` / `dangerFullAccess` / `externalSandbox`。
- **L1 Git Worktree + Snapshot（必做，3 天）**：每 session 一个 worktree，写文件前快照，失败可回滚。**"隔离副作用"性价比最高，跨平台零依赖。**
- **L2 强隔离（可选，opt-in）**：Docker 容器 或 远程 Linux 主机（SSH）。Windows 用户引导到 WSL2，**不要在 Windows 原生做 sandbox**。

**最重要一条：不要为 sandbox 推迟 v1。** L0+L1 覆盖 95% 真实风险（删错文件、跑错命令），L2 只在企业场景需要。

### 3.6 Storage

| 方案 | 评价 |
|---|---|
| **JSONL append-only event log** | ✅ **session 的 source of truth**。一行一事件，可 `tail -f`、replay、diff、崩溃安全（只丢最后一行）。**resume/fork/rollback/compact/eval 回放全靠它** |
| **`better-sqlite3@13.0.3`**（7,547★，1,606 万/周） | ✅ **索引层**。同步 API（在 agent 里反而好用）、FTS5 全文检索、需 native build（Windows 有 prebuild） |
| **`node:sqlite`**（Node 22+ 内置） | ⚠️ 省掉 native build，但 API 仍演进、工具生态少 |
| **`drizzle-orm@0.45.4`**（4,736 万/周） | ⚠️ 要 migration/类型安全时加；v1 不需要 ORM |
| **Postgres** | ❌ v1 不要。本地 harness 引数据库服务是自杀 |
| **event-sourcing 框架** | ❌ 自己写 reducer，60 行 |

**建议**：`JSONL（真相） + better-sqlite3（索引：sessions / token 记账 / FTS5）`。**JSONL 必须权威，SQLite 随时可重建**——这保证未来换存储零成本。

### 3.7 DI / Plugin 框架（**陷阱，但值得读源码**）

| 方案 | Stars | 评价 |
|---|---:|---|
| **plain registry + TS interface** | — | ✅ **v1 唯一正确解**。10 行，类型安全，零学习成本 |
| **`cordis`** | 9,719 | **DeepSeek Harness 底座**（topics 明写 cordis）。service/plugin 生命周期设计优秀，**值得读源码**，但引入即接受它的世界观 |
| `inversify` | 12,056 | ❌ 装饰器 + 反射，重，ESM 冲突多 |
| `tsyringe` | 6,018 | ❌ 同上，更轻但仍不必要 |

**判断标准**：**插件点 <10 个、工具 8–15 个时，DI 框架是纯负资产**；价值在 50+ 服务的大团队。**DeepSeek Harness 能用 cordis 是因为它真要做平台；你 v1 不是。**

### 3.8 MCP

**`@modelcontextprotocol/sdk@1.32.2`**（8,807 万/周；TS SDK 13,720★，Python SDK 24,780★）。

- **v1 只做 MCP Client**（stdio + Streamable HTTP 两种 transport），把外部工具接进来。
- **不要自己发明 tool 协议**——MCP 已赢了这一层（见 6.2）。
- **不要 v1 就做 MCP Server**——那是产品成熟后的事。
- **注意**：MCP 工具参数是外部 JSON Schema → 用 `ajv` 校验，不要强行转 Zod（见 3.4）。

### 3.9 测试与 Eval

| 工具 | Stars | 下载 | 定位 | 判决 |
|---|---:|---|---|---|
| **`vitest@5.1.0`** | — | 1.77 亿/周 | 单元测试 + **session replay 断言** | ✅ 必装 |
| **`promptfoo@0.125.1`** | 26,905 | — | LLM/prompt 回归、CI、red-team | ✅ **主选 eval** |
| **`inspect_ai@0.3.287`** | 3,189 | 290 万/月 | 英国 AISI 严谨 agent eval（带 sandbox 执行） | ⚠️ 要发 benchmark 数字才用 |
| **`langfuse`** | 37,101 | — | tracing/observability | ⚠️ 有真实用户后再加 |
| **`openai/evals`** | 19,710 | — | 官方 eval | ❌ 维护放缓 |

**最重要的洞察（比工具选型重要）**：

> **harness 的 eval 不是"测 prompt"，是"测 trajectory"。**

harness 的输出不是一个字符串，是一串 `(模型输出 → 工具调用 → 工具结果 → 下一模型输出)`。正确做法：
1. **用 JSONL session log 做回放**（这就是 3.6 里 JSONL 必须权威的原因）。
2. 断言**工具调用序列**（顺序、参数、次数），不只是最终文本。
3. 用 `vitest` 写"给定固定模型输出 → 应产生固定事件序列"的确定性测试（**mock 掉模型**，毫秒级、100% 稳定）。
4. 只有"模型质量"层面的回归才用 `promptfoo`（真实 API，慢、贵、不稳定）。

**`vitest` + `promptfoo` 足够覆盖 90%，不要自研 eval 框架。**

## 4. 技术栈决策矩阵与 3 套方案

### 4.1 决策矩阵（权重针对"中国 + solo/小团队 + 2026"）

权重：迭代速度 25% / 生态与库 20% / 开发者熟悉度 15% / 分发体验 15% / 性能与启动 10% / 可维护性 10% / 中国区可用性 5%

| 维度（权重） | TypeScript | Python | Rust | Go |
|---|---:|---:|---:|---:|
| 迭代速度 (25%) | 5 | 5 | 2 | 4 |
| 生态与库 (20%) | 5 | 4 | 2 | 3 |
| 开发者熟悉度 (15%) | 5 | 4 | 2 | 3 |
| 分发体验 (15%) | 3 | 2 | 5 | 5 |
| 性能与启动 (10%) | 3 | 2 | 5 | 4 |
| 可维护性 (10%) | 4 | 3 | 3 | 4 |
| 中国区可用性 (5%) | 4 | 4 | 4 | 4 |
| **加权总分** | **4.35** | **3.65** | **2.95** | **3.80** |

**结论：TypeScript 4.35 > Go 3.80 > Python 3.65 > Rust 2.95。**

**注意 Go 排第二**——**如果你已是 Go 团队，不要因为本文主推 TS 就改语言**，0.55 的分数差远小于"团队熟悉度"的真实成本。**Rust 的 2.95 是给"分发即产品"场景的，不是给"我想做个 harness"的。**

### 4.2 方案 A：激进最小（MVP，2–3 周，验证想法）

**定位**：证明"我能做出可用的 harness"。**目标 2000 行以内**。不做 Web、不做 sandbox、不做插件。

```json
{
  "type": "module",
  "engines": { "node": ">=24" },
  "dependencies": {
    "openai": "7.53.0",
    "zod": "4.6.7",
    "picocolors": "1.1.1",
    "commander": "15.0.0",
    "dotenv": "18.0.9"
  },
  "devDependencies": {
    "typescript": "7.0.2",
    "tsx": "4.23.15",
    "vitest": "5.1.0",
    "@types/node": "26.6.6"
  }
}
```

**技术决策**：TUI 用 `readline` + ANSI 手写（**不用 Ink**）；存储 JSONL 单文件（**不用 SQLite**）；Sandbox 只有 approval policy（**不做隔离**）；工具**硬编码 8 个**（read_file / write_file / edit_file / bash / glob / grep / list_dir / todo_write）；模型单 provider（OpenAI 兼容）。

**必须接受**：没有 Web UI、不能 resume、Windows 上 bash 工具只能跑 pwsh、没有强隔离（用户得信任模型）。

**价值**：`mini-swe-agent` 证明 100 行能到 74%。**先做到"能用"，再谈"好"。**

### 4.3 方案 B：均衡推荐（**主推**，2–3 个月，可发布的开源 harness）

**定位**：能进 ACP Registry、有 Web UI、能 resume、跨平台可用。

```json
{
  "type": "module",
  "engines": { "node": ">=24" },
  "bin": { "harness": "./dist/cli.js" },
  "dependencies": {
    "openai": "7.53.0",
    "@anthropic-ai/sdk": "1.6.0",
    "zod": "4.6.7",
    "ajv": "8.20.0",
    "@clack/prompts": "1.8.1",
    "picocolors": "1.1.1",
    "commander": "15.0.0",
    "better-sqlite3": "13.0.3",
    "@modelcontextprotocol/sdk": "1.32.2",
    "hono": "4.13.16",
    "dotenv": "18.0.9",
    "yaml": "2.9.1"
  },
  "optionalDependencies": { "node-pty": "1.1.0" },
  "devDependencies": {
    "typescript": "7.0.2",
    "tsup": "9.0.0",
    "vitest": "5.1.0",
    "promptfoo": "0.125.1",
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "ink": "8.0.0",
    "vite": "8.3.6",
    "@vitejs/plugin-react": "6.2.1"
  }
}
```

**关键决策与理由**：
- **`node-pty` 放 optionalDependencies**——装不上不阻断主流程（2.1 里最重要的对策）。
- **`better-sqlite3` 需 native build**（Windows 有 prebuild）；装不上就降级纯 JSONL（**架构上必须支持这个降级**）。
- **Web UI 用 `hono` + SSE**，不用 Next。
- **ACP server mode 放 v1.5**，但**架构从第一天就按"事件流 → 可序列化"设计**（见 5.1），这样加 ACP 是 3 天不是 3 周。

**必须接受**：npm 分发的启动延迟（150–350ms）、Windows 上 bash 工具要探测 shell、跨平台 sandbox 只能到 L1。

### 4.4 方案 C：生产级（6–12 个月，要卖钱 / 企业部署）

在方案 B 之上增加（**每项都是"有真实需求再加"，不是"提前搭好"**）：

- **隔离层（三选一，不要全做）**：Docker 容器（跨平台统一，推荐）/ `@anthropic-ai/sandbox-runtime@0.0.81`（仅 mac+linux）/ 远程 Linux worker（SSH，Windows 用户的正确答案）。
- **可观测性**：OpenTelemetry（trace = 一次 turn 的完整事件树）；`langfuse`（可选，接自己的 OTel）。
- **存储升级**：JSONL 保留做冷归档；Postgres 17 仅在多用户/团队场景引入。
- **协议**：ACP server（进 Registry）+ MCP server（对外暴露工具）+ JSON-RPC app-server 模式（IDE 集成）。
- **质量**：promptfoo 进 CI（每次 PR）+ `inspect_ai`（要发 benchmark 数字）+ 自建 trajectory replay 测试集（>100 条真实任务）。
- **分发**：npm（主）+ `bun build --compile`（单二进制，可选）+ Docker image。

**必须接受**：3 个以上部署形态的维护成本、native 模块 × 多平台的 CI 矩阵、协议版本的向后兼容负担。**警告：90% 的项目死在从 B 直接跳到 C 的路上。**

### 4.5 "如果选 X，你必须接受 Y"

| 选择 | 你必须接受 |
|---|---|
| **TypeScript** | Node 启动延迟、native 模块（`node-pty`/`better-sqlite3`）的跨平台构建矩阵、ESM/CJS 撕裂、Windows 路径与信号差异 |
| **Python** | 分发是硬问题（必须上 `uv`）、asyncio 一路到底、TUI 只能用 `prompt_toolkit`、别指望单二进制 |
| **Rust** | 开发速度 1/3、自己写 SSE 解析和 tool-call 增量拼装、每次调 prompt 等 40 秒编译 |
| **Go** | LLM SDK 生态薄（Anthropic 要自己写）、JSON Schema 类型推导弱；换来 Bubble Tea + 单二进制 |
| **Vercel AI SDK** | provider 特异字段被抽象掉（`reasoning_content`/thought signature 走 `providerOptions`）、v7 迭代快带来的 breaking change |
| **Ink** | repaint 成本、**丢失 scrollback**、只能做面板不能做全屏 |
| **Docker 做 sandbox** | 用户必须装 Docker、Windows 要 WSL2 后端、冷启动 +200ms |
| **JSONL only（不上 SQLite）** | 无法快速检索历史 session、token 记账要全表扫 |
| **cordis / DI 框架** | 一套完整世界观 + 学习成本，换来"真能长成平台" |
| **多 provider 抽象** | 每个 provider 的 bug 你都要在抽象层复现一遍 |

## 5. 值得抄的架构模式 / 不要碰的过度设计

### 5.1 值得抄的 8 个模式

**① Thread / Turn / Item 三层数据模型（抄 codex）**
2026 年被验证得最充分的数据模型：`Thread` = 可持久化/可 resume/可 fork 的会话；`Turn` = 一次用户请求 + 全部 agent 工作，含多个 Item；`Item` = 原子 I/O（`agentMessage` / `commandExecution` / `fileChange` / `mcpToolCall` / `reasoning` / `plan`）。
**为什么值得抄**：天然支持流式（`item/agentMessage/delta`）、审批（Item 是审批单位）、回滚（`thread/rollback`）、diff 展示（`turn/diff/updated`）。**如果你的数据模型是"messages 数组"，上面每个功能都要重新发明。**

**② Core 是库，不是进程（先库后 server）**
opencode 和 codex 都做了 client/server 分离，但**顺序是"先有 core 库，再包一层 JSON-RPC"**。✅ 从第一天就把 core 设计成 `runTurn(input): AsyncIterable<Event>`——纯函数式、无 IO 依赖、可测试。✅ 要接 IDE / Web / 远程执行时再包 `app-server`（JSON-RPC over stdio JSONL）。❌ **不要一开始就做 server**——你会花两周调协议序列化，而 core 还没跑通。

**③ 事件溯源 session log（JSONL）**
每 session 一个 `.jsonl`，一行一事件，append-only。收益：resume、fork、rollback、compact、**eval 回放**、崩溃恢复、用户可 `tail -f` 排障。**成本：60 行。**

**④ Headless `--json` 模式从第一天就有**
`codex exec --json` 输出 JSONL 事件流。**这一个开关同时给你：CI 集成、脚本化、eval 基础设施、第三方 SDK。** 实现成本极低（复用事件流序列化），**没有它的项目后期都要补，且补起来很痛。**

**⑤ Approval Policy 抽象（词汇直接抄 codex）**
`readOnly` / `workspaceWrite` / `dangerFullAccess` / `externalSandbox` + 响应 `accept` / `acceptForSession` / `decline` / `cancel`。**这套词汇正在成为事实标准**（见 6.1），自己发明名字是纯损失。

**⑥ 工具先硬编码 8–12 个，插件只做 MCP**
硬编码：`read_file` / `write_file` / `edit_file` / `bash` / `glob` / `grep` / `list_dir` / `todo_write`；插件：**只有 MCP**（MCP 是外部世界，不是你的架构）。❌ 不要做"工具注册中心 + 权限 + DI + 版本管理"——那是 6 个月后的你才需要的。

**⑦ Provider 适配层只做 2 个**
`OpenAICompatible`（覆盖国内 90%）+ `Anthropic`。**不要为"未来可能支持 20 家"设计插件式 provider 注册表。** 加第三家时再抽象，你会发现抽象点在哪。

**⑧ ACP server mode = 免费分发（v1.5 性价比之王）**
ACP Registry 2026-01 上线，**实现一次，自动出现在 Zed 和 JetBrains 的 agent 列表里**（见 6.3）。成本约 3 天（前提是 ② 做对了），收益是"被两个主流 IDE 发现"。

### 5.2 不要碰的 9 个过度设计

| # | 陷阱 | 为什么是陷阱 | 证据 |
|---|---|---|---|
| 1 | **过早 multi-agent** | 单 loop 就能赢。真实收益只在"任务可并行且子任务独立"时出现，coding 任务大多强序列依赖 | `mini-swe-agent` 100 行 >74%；`learn-claude-code` 单 loop 79,986★ |
| 2 | **过早 plugin / DI 系统** | 插件点 <10 个时 DI 是负资产。你会花 2 个月做"可扩展性"，然后发现用户只要 8 个工具 | `cordis` 适合 DeepSeek Harness（真做平台），不适合你 |
| 3 | **过早 RAG / memory / 向量库** | agent 有 `grep` 和 `glob`。**代码库检索的正确解是 ripgrep，不是 embedding** | `Graphify-Labs/graphify` 143,358★ 的卖点恰是 **"no vector store"** |
| 4 | **自研 LLM 抽象层** | 你要的抽象 200 行就够，自研的 2000 行版本会持续漏 provider 特性 | 见 3.1：AI SDK / LiteLLM 已成熟 |
| 5 | **自研 TUI 框架** | Ink / Bubble Tea / Ratatui / Textual 都在，且都比你的好 | — |
| 6 | **自研跨平台 sandbox** | 2026 年没标准，Windows 更没有。会掉进 AppContainer/ACL 深渊 | `sandbox-runtime` 仍 0.0.81 且不支持 Windows |
| 7 | **自研 eval 框架** | 先用 20 个真实任务跑通 `vitest` + `promptfoo`，再谈框架 | — |
| 8 | **自研协议** | MCP 赢了 tool 层，ACP 赢了 editor 层。自研 = 自绝于生态 | 见 6.2 / 6.3 |
| 9 | **v1 就做 Electron 打包** | asar + native 模块 + 签名 + 自动更新是 3 个月的独立项目。**Web UI + 本地端口就够** | — |

**一条总纲**：**这个领域最贵的东西不是功能，是"你为不存在的需求付出的架构复杂度"。** 2026 年的 star 榜同时奖励两个极端——"everything is a plugin"（deepseek-harness 274,709★）和"bash is all you need"（learn-claude-code 79,986★）——**中间地带没有赢家**。所以：**要么极简且极致，要么真做成平台。不要做"半平台"。**

## 6. 2026 年的趋势判断

### 6.1 Sandbox：没有实现标准，但"策略词汇"在收敛

- 跨平台 sandbox 仍无标准：macOS Seatbelt、Linux bubblewrap/Landlock、**Windows 无等价物**。`@anthropic-ai/sandbox-runtime` 仍 `0.0.81`（83 万周下载）且不支持 Windows。
- 但 `readOnly` / `workspaceWrite` / `dangerFullAccess` / `externalSandbox` 这套**策略词汇**已被 codex 定义并被广泛借用。
- **判断**：2026–2027 会有"策略标准"但没有"实现标准"。**行动：抄词汇，不抄实现；做 L0+L1，把 L2 做成可插拔。**

### 6.2 MCP：已赢下 tool 层，且正在基础设施化

证据链（按时间）：
- 起源 Anthropic → **现由 Linux Foundation 的 Agentic AI Foundation (AAIF) 托管**。
- 2026-03 CNCF AI Tech Coordination Group 明确：**MCP = tool-exposure 协议，A2A = agent-to-agent 协议**。
- CNCF TOC 发起 [initiative #1746](https://github.com/cncf/toc/issues/1746) 正式评估 MCP 作为 Kubernetes 原生 wire spec（含 Agent CRD、gateway 模式）。
- [kagent](https://kagent.dev/)（CNCF Sandbox，Solo.io）的 CRD 里已出现 **`AgentHarness`** 资源类型。
- Safari 27 把 MCP 推到浏览器层（WebMCP）；`@modelcontextprotocol/sdk` 8,807 万周下载。

**判断**：**MCP 是"必须支持"而非"可选"。** 但注意：**codex 的 app-server 明确放弃了 MCP 作为控制面**（"streaming diffs、approval flows、thread persistence 不适配 MCP 的 tool 模型"）——**MCP 赢的是 tool 层，不是 session/control 层。你要做 MCP client，不是"MCP 万能"。**

### 6.3 ACP：赢下 editor↔agent 层，且已形成分发渠道

- [ACP Registry 于 2026-01-28 上线](https://zed.dev/blog/acp-registry)：**注册一次，自动出现在所有 ACP 兼容客户端**。已收录 Claude Code、Codex CLI、GitHub Copilot CLI、OpenCode、Gemini CLI。
- **Zed 和 JetBrains 已内置 Registry 支持**（JetBrains 是共同推动方）。
- 官方明确 **Agent Extensions 方案将被 deprecate，Registry 取代之**。
- `agentclientprotocol/agent-client-protocol` 4,587★（Rust 实现）。

**判断**：**solo 团队 2026 年性价比最高的分发机会。** 实现 ACP server mode（约 3 天，前提 core 已是事件流）→ harness 出现在 Zed 和 JetBrains 里。**比做官网、写文档、发 Twitter 都有效。**

### 6.4 A2A：还没定，先观察

`a2aproject/A2A` 26,438★（Google）。CNCF 已定位为 agent-to-agent 协议，但**生态采用度远低于 MCP，与 MCP 的边界仍在讨论**。**v1 不碰，v2 再评估。**

### 6.5 Eval-driven development：harness 正变成一门工程学科

- 2026 年出现专门教学内容：`walkinglabs/learn-harness-engineering` 23,444★、`bojieli/ai-agent-book` 57,326★、`lintsinghua/claude-code-book` 4,356★（42 万字）。
- `inspect_ai`（UK AISI）290 万月下载，说明**严肃 eval 需求真实存在**。趋势：**"harness 质量 = eval 套件质量"正在成为共识**。模型越强，瓶颈越从"模型会不会"转向"harness 有没有把上下文喂对"。

**行动**：**从第 2 周就建 trajectory 回放测试集**（JSONL + vitest），长期复利最高。

### 6.6 两极分化：中间地带没有赢家

| 极 | 代表 | Stars |
|---|---|---:|
| **"Everything is a Plugin"** | `deepseek-ai/deepseek-harness`（cordis 底座） | 274,709 |
| **"Bash is all you need"** | `shareAI-lab/learn-claude-code` | 79,986 |

两者都极成功，**而"30 个工具、20 个插件、5 层抽象的中间形态"没有一个进 Top 20。** 这不是审美问题，是**用户认知成本**问题：harness 是每天用的东西，**"一句话说得清"本身就是产品力**。

### 6.7 中国生态：TS 做 harness，Python 做框架，模型厂商亲自下场

- **harness 侧**：DeepSeek Harness 274,709★（TS）、Qwen Code 29,048★（TS）、ZCode 8,522★（TS）、DeepSeek-Reasonix 36,111★（Go）、CowAgent 47,818★（Python）；**框架侧** ms-agent 4,423★、agentUniverse 2,429★、Mini-Agent 3,069★（全 Python）。
- **结构性事实**：**模型厂商自己做 CLI** → CLI harness 是模型的分发渠道 → **你的差异化不能是"又一个通用 CLI"**，只能是架构（插件化）、场景（垂直领域）或体验（TUI/协作）。
- **技术红利**：国内模型 API 基本 OpenAI 兼容 → **一个 `OpenAICompatible` 适配器覆盖 DeepSeek/Qwen/GLM/Moonshot/阶跃/vLLM 自建**。这是 4.3 里"只做 2 个 provider"能成立的根本原因。

### 6.8 一句话总结

> **协议层在收敛（MCP + ACP），实现层在分化（TS/Rust/Go 各有所长），产品层在极化（极简 vs 平台）。你的机会在"实现层用对语言 + 协议层免费搭车 + 产品层选一个极端"。**

## 附录：数据获取与复现

- **仓库元数据**：`https://api.github.com/search/repositories?q=repo:owner%2Fname+repo:...`（分块，每块 ≤240 字符）+ `https://api.github.com/repos/{owner}/{repo}`（单查）。core API 在调研中段耗尽 60/h 配额（`403`），之后全部改用 search API（10/min，间隔 7–9 秒）。
- **npm 下载**：`https://api.npmjs.org/downloads/point/last-week/{pkg}`；**PyPI 下载**：`https://pypistats.org/api/packages/{pkg}/recent`（`last_month`）。**版本号**：`https://registry.npmjs.org/{pkg}/latest`、`https://pypi.org/pypi/{pkg}/json`（本文所有版本号均实测）。
- **协议事实**：[Zed ACP Registry 公告（2026-01-28）](https://zed.dev/blog/acp-registry)、[CNCF TOC #1746 报道](https://forkast.news/cncf-evaluates-mcp-as-the-cloud-native-agent-wire-spec-and-the-standardization-arc-just-reached-infrastructure/)、[Codex app-server 参考](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)。