# ADR 0001：第一期已确认的使用体验决策

> 状态：**已确认**（2026-11-07 与用户逐题讨论，5 题均选推荐项）
> 原则（用户明确要求）：**凡是影响使用效果的决策，必须先问用户或与之讨论，不擅自替用户定。**
> 后续批次（项目指令文件 / 工具集裁剪 / 上下文预算 / 多 provider / MCP / ACP / Web）到对应阶段前再讨论，不提前拍死。

## 决策集

| # | 决策 | 选定 | 直接影响的使用效果 | 被否决的替代 |
|---|---|---|---|---|
| D1 | 主模型 / API | **DeepSeek 官方 API** | 工具调用可靠性、上下文长度、成本、国内直连；决定先写哪个 adapter | Claude / OpenAI / 本地 Ollama / 先做多 provider 抽象 |
| D2 | 用途定位 | **通用编码 CLI** | 决定 8 个工具怎么选、system prompt 怎么写、"做成"的标准 | 垂直场景（小说/inkos）/ 通用任务助理 / 通用骨架靠配置切 |
| D3 | 默认自主度 | **workspace-write + 危险才问**（三态 allow/ask/deny） | **打断频率 = 体感核心**；工作区内自由读写，敏感 bash 与越界写才弹确认 | read-only 每次写都问 / danger-full-access 全自动 / 逐条确认 |
| D4 | 交互形态 | **交互式 TUI + `--json` headless** | 能边看边打断/插话；同时给 CI、脚本、eval 留口子 | 纯 print 一次性 / 先 print 后交互 / 纯 --json |
| D5 | 成功标准 | **我自己每天能用它干活** | 精力优先给稳定性、resume、上下文不炸、权限不烦人；功能面可少但别半路崩 | 跑通固定基准 / 做成开源项目 / 先把架构搭漂亮 |

## 由决策推导出的硬约束（不可协商）

1. **core 是库，不是进程**。`runTurn(input): AsyncIterable<Event>` 是唯一对外入口；core 不 import 任何 TUI/Web 代码。（D4）
2. **事件日志 JSONL 是唯一真相**。任何"模型看到的东西"都必须能从日志重建。（D5 的 resume 要求）
3. **`--json` 从第一天就有**。D4 要求两种消费者共用同一事件流序列化。
4. **L0 approval policy 三态 + 一次性授权**，静默 ≠ 批准。（D3）
5. **DeepSeek 是唯一 provider**，adapter 只写 `OpenAICompatible` 一个；不提前做注册表。（D1）
6. **工具先硬编码 8 个**，面向编码任务；不做插件系统、不做 MCP 起步。（D2）
7. **压缩先做零 LLM 成本的第 1/2 层**（落盘 + 规则裁剪），阈值绑定模型 context limit，不硬编码百分比。（D5 的"30 轮不炸"）
8. **不抄 DSH 覆盖面**：Cordis / 插件树 / 五表面 / PTC 全部推迟。

## 环境事实（2026-11-07 实测）

| 项 | 值 |
|---|---|
| 目标目录 | `C:\Users\liangyuan\code\llm-harness`（原为空，仅文档） |
| Node | **v22.23.2**（`AppData\Local\hermes\node\node.exe`） |
| pnpm / npm / git | 12.16.1 / 有 / 有 |
| tsx / bun | 未安装 |
| git 仓库 | 原无，本期 `git init` |
| `DEEPSEEK_API_KEY` | 环境变量中**未检测到**（待用户提供） |

**版本兼容性实测**（registry.npmjs.org `/latest`）：

| 包 | 版本 | engines.node |
|---|---|---|
| openai | 7.53.0 | `>=22.0.0` ✅ |
| zod | 4.6.7 | — |
| commander | 15.0.0 | `>=22.12.0` ✅（22.23.2 满足） |
| picocolors | 1.1.1 | — |
| dotenv | 18.0.9 | `>=12` ✅ |
| typescript | 7.0.2 | `>=16.20.0` ✅ |
| tsx | 4.23.15 | `>=18.0.0` ✅ |
| vitest | 5.1.0 | `^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0` ✅ |

**结论：本机 Node 22.23.2 足够，不需要另装 Node 24。** `engines` 定为 `>=22.19`（对齐 pi 的门槛），原文档写的 `>=24` 已放宽。

## DeepSeek 连接参数（取自本地 DSH 源码 `dsh-sdk-minimal/cordis.patch.yml`）

| 参数 | 值 | 来源 |
|---|---|---|
| 环境变量 | `DEEPSEEK_API_KEY` | `apiKeyEnv: DEEPSEEK_API_KEY`（L29） |
| 默认 context window | **1,000,000** | `Number(process.env.DSH_CONTEXT_WINDOW ?? 1000000)`（L30） |
| 流空闲超时 | 172,800,000 ms（48h） | `streamIdleTimeoutMs`（L31），SDK 侧不必照抄 |
| Base URL | `https://api.deepseek.com`（OpenAI 兼容） | DeepSeek 官方；`openai` SDK 通过 `baseURL` 指定 |

> 模型名（`deepseek-chat` / `deepseek-reasoner`）与 `reasoning_content` 字段属于**会改变使用效果**的决策，见 ADR 0002 待讨论项。
