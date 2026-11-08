# 从 0 构建自己的 Agent Harness：架构分析与开发路线

> 调研对象：**DeepSeek Harness (DSH) 本地真实源码**（完整树 287 个包）+ **Claude Code 官方文档与社区逆向** + **GitHub 生态实测数据**。
> 详细证据见同目录三份调研：`research/dsh-architecture.md`、`research/claude-code-and-prior-art.md`、`research/ecosystem-and-tech-stack.md`。
> 本文是**决策文档**：先给结论，再给理由，最后给可执行的路线。

---

## 0. 一页结论（TL;DR）

| 问题 | 结论 |
|---|---|
| **harness 到底是什么** | 不是编排框架。Anthropic 官方定义：*"Claude Code is the layer around the model that provides the tools and manages the context the model sees. **This surrounding layer is what the term agentic harness refers to.**"* → **harness = 工具面 + 上下文管理**。 |
| **语言** | **TypeScript + Node 24**（加权 4.35 > Go 3.80 > Python 3.65 > Rust 2.95）。理由不是"TS 更好"，而是 **TS 的坑都是已知且有对策的坑**，而 Rust 的坑是"你要重写整个 LLM SDK 生态"。 |
| **架构范式** | **事件溯源 session log + 工具流水线 + 单 loop**。不要一开始做插件系统、不要做 multi-agent 编排、不要做 client/server。 |
| **最该抄的一件事** | **模型可见历史是"投影"，不是日志本身**（DSH 的 `surfaceOp: append \| replace`）。这一条同时解决压缩、审计、重试分叉、崩溃恢复。 |
| **最大的坑** | **跨平台 sandbox 没有统一 API**（各家自己造轮子：`@anthropic-ai/sandbox-runtime` 仅 mac/linux、DSH 自己写了三平台 runner）。但 **Windows 并非无解**——DSH 实测用 ACL restricted-token 实现了。**对你的建议仍是别自建**（成本高、且只是 partial 强制），用容器/approval policy 更划算。 |
| **MVP 规模** | **2000 行以内，2–3 周**。`mini-swe-agent` 证明 100 行能到 74% SWE-bench。**先能用，再谈好。** |
| **差异化方向** | 模型厂商（Qwen/智谱/DeepSeek）都已自己下场做通用 CLI → **不要做"又一个通用 CLI"**。 |
| **分发性价比之王** | **ACP server mode**（~3 天成本，自动进入 Zed + JetBrains 的 agent 列表）。 |

**一句话**：抄 **数据模型** 和 **边界约束**，不要抄 **功能覆盖面**。DSH 的 agent 内核只占它总代码量的 **4%**，剩下 96% 是产品。

---

## 1. 先对齐概念：harness 的第一性原理

### 1.1 三层结构

```
┌─────────────────────────────────────────────────────┐
│  模型 (LLM)        ← 智能在这里，不在你的代码里        │
├─────────────────────────────────────────────────────┤
│  Harness           ← 你写的这一层                    │
│  ├─ 工具面：模型能做什么（read/write/bash/grep/…）    │
│  ├─ 上下文管理：模型此刻看到什么（组装/裁剪/压缩）     │
│  ├─ 权限：模型被允许做什么                           │
│  └─ 循环：gather → act → verify → 再 gather          │
├─────────────────────────────────────────────────────┤
│  产品外壳           ← TUI / Web / IDE / SDK          │
└─────────────────────────────────────────────────────┘
```

**关键认知**：模型是**非确定性**的。harness 的全部工程价值，来自"如何让一个非确定性系统在有限上下文里持续产出正确结果"。

### 1.2 十条原理（按重要性排序）

| # | 原理 | 落地含义 |
|---|---|---|
| P1 | **Agency 在模型里** | 别写 if-else 状态机假装智能。你提供工具和环境，让模型决策。 |
| P2 | **Context 是有限且会腐烂的资源** | 上下文不是越多越好。无关信息会主动降低模型表现（context rot）。 |
| P3 | **前缀稳定 > 一切微优化** | 任何逐轮变化的状态都**不能**插进消息流前部，否则 KV cache 全废。 |
| P4 | **工具是与非确定性系统的契约** | 工具描述的质量直接决定可靠性。"Be concise" 无效，一个 few-shot 示例有效。 |
| P5 | **权限必须由 harness 强制，且静默 ≠ 批准** | 不能靠 prompt 说"请不要删库"。要代码级拦截。 |
| P6 | **错误要压缩进上下文，不是原样倾倒** | 失败信息应被裁剪（头尾摘录），成功的大结果应落盘给路径。 |
| P7 | **循环要能被外部观察、暂停、恢复** | 事件流必须是可序列化的。这是 eval、CI、SDK、IDE 集成的前提。 |
| P8 | **隔离"脏上下文"是子 agent 的唯一刚需** | 子 agent 不是为了并行，是为了不让探索过程污染主上下文。 |
| P9 | **必须有死循环兜底** | 模型会重复同一动作。要检测并打断（crush 的 81 行 SHA-256 滑窗）。 |
| P10 | **最少的抽象，直接调 API** | Anthropic 自己的立场：先用 API，别用框架。 |

---

## 2. 三个参考架构的对比

### 2.1 Claude Code —— 约束驱动（闭源，事实标准）

**规模**：TypeScript + Node 打包，TUI 用 Ink。154,769 stars，**闭源**（`anthropics/claude-code` 只有 issue 和 release）。

**核心**：单线程 while 循环 + 字符串级工具 + 多层上下文裁剪 + 规则式权限。**复杂度不在循环里，而在循环周围。**

**最值得学的不是功能，是约束**：

| 约束 | 具体做法 | 为什么 |
|---|---|---|
| 工具结果硬上限 | 通用 25,000 token；Bash inline ~30,000 字符；Glob 100 条 | 防止单次结果撑爆上下文 |
| **成功结果落盘，失败结果裁剪** | Bash 成功 >30K 字符 → 给**文件路径**；失败 >10K → **只给头尾摘录、不给路径** | **失败信息应被裁剪而非转发**（最反直觉、最有设计感的一条） |
| Edit 是字符串替换 | 三条硬检查：read-before-edit / 精确 match / 唯一性 | token 效率 + 模型可靠性；**但 Codex 走 patch 路线，说明这是权衡不是真理** |
| 权限三态 | allow / ask / deny（不是布尔） | 二态无法表达"这次可以，下次要问" |
| **参数匹配被故意禁用** | `Bash(command:rm *)` 这类规则不生效 | `cd /tmp && rm` 可绕过 → **别对自由文本做子串匹配当安全边界** |
| Hooks 三值退出码 | 0 = 无裁决 / 2 = 阻断 / 其他 = 非阻断噪音 | fail-open by default，fail-closed by explicit code |
| 子 agent 单向单次 | 输入 prompt → 输出一条摘要 | **接口约束，不是偏好**：天然防止递归爆炸 |
| 压缩阈值动态 | **"92%" 是错的**，实际绑定模型 context limit（1M 模型约 967K ≈ 96.7%） | 硬编码百分比是陷阱 |

### 2.2 DSH —— 平台化驱动（本地有完整源码，最值得读架构）

**规模**（完整 npm 安装树实测，非估算）：**287 个包**；`lib/` JS **901 文件 / 602,305 行 / 36.8 MB**（rollup 打包产物，非可读源码）；`.d.ts` **2,026 文件 / 112,397 行 / 5.4 MB**；README **566 文件 / 48,316 行**。274,709 stars，MIT。

**但注意这个分布**（关键洞察）：

```
agent 核心（tools 368KB + subagent 375KB + llm 276KB + session 210KB
          + app-boot 209KB + agent-loop 74KB + agent 66KB）
  ≈ 1.6 MB / 约 28 万行  ←  agent 内核，占全部 JS 的 4%
全部 JS 36.8 MB / 约 60 万行
前两名 UI 包：documentpreview 14.1 MB + settings-account 5.2 MB = 52%
```

**结论：agent 内核不大，产品很大。** 抄内核的数据模型，别抄产品的覆盖面。

**四个核心抽象**：

1. **Cordis 上下文** — 一切皆插件，服务通过 `ctx.xxx` 注入，随宿主 fiber 自动注销。`Context` 是 **Proxy**，`isolate()` 让同一服务的两个实现共存。
2. **Session 事件日志** — append-only，**是所有状态的唯一真相**；模型看到的 messages 是从日志**投影**出来的。
3. **工具六段流水线** — `tools/pre-execute → guards → tools/execute → tools/post-execute → finalizeContent → tools/result`。
4. **Agent loop** — 唯一实现 `ReactLoopAgent`，只做一件事：日志 → 请求 → 流 → 工具 → 日志。

**DSH 独有的、真正值得抄的 12 条设计**（按复制价值排序）：

| # | 设计 | 价值 |
|---|---|---|
| 1 | **模型可见历史是投影，不是日志** | `surfaceOp: 'append' \| {op:'replace', startSeq, endSeq}` 让压缩/图片卸载/插件改写全部**不删日志**。多数 harness 直接改 messages 数组 → "压缩后无法审计""重试后历史分叉"无解。 |
| 2 | **请求头/请求体分离** | `request/header` 只记 config + tools、**不记 prompt**；prompt 变化走 `systemPromptUpdate: 'in-history'` 追加到缓存之后。直接决定 KV cache 命中率。 |
| 3 | **重试在 durable step 边界且先落盘再退避** | 等待之前就进日志 → "重试过的请求"和"原始请求"一样可重建。多数 harness 的 retry 是内存循环，崩溃后无从得知重试过几次。 |
| 4 | **工具 guard 单调性** | 拒绝**不可被后续 listener 翻回**，消除"策略插件顺序决定安全性"这类漏洞。 |
| 5 | **双 inbox（`next-step` / `next-turn`）且持久化** | "打断当前计划但保留待办"是**日志状态**不是内存状态。这个二分多数 harness 缺。 |
| 6 | **审批不带工具参数、只有一次性授权、`never` 派发前确定性拒绝** | 三条都是"宁可少功能也不在用户不知情时放权"。 |
| 7 | **沙箱不可用即 fail closed** | `SANDBOX_UNAVAILABLE`，且区分 `full` / `partial` enforcement —— 承认 partial 比假装 full 诚实。 |
| 8 | **fork seed 只到父最后一个已完成 turn** | 为前缀复用放弃灵活性，方向正确的取舍。 |
| 9 | **格式版本升级判据写成可执行规则** | "能解析不报错 ≠ 正确"、"新增普通事件不升版本"、"拿不准就升"。多数项目没有这条规则，格式演化于是变成考古。 |
| 10 | **UI 是插件树，运行中可装卸** | 把插件系统从"开发者便利"变成"产品能力"。 |
| 11 | **`inject` 是门控而非可选依赖** | 配合"行顺序不承载加载语义"——组合自由度的来源。 |
| 12 | **每包自带 invariant 伴随包** | 把"不变量"从注释变成可执行代码。 |

**官方最小树**：`dsh-sdk-minimal/cordis.patch.yml` 只有 **158 行 / 32 个 `- id:` 行**，不叠在 `dsh-base` 上，刻意排除 base/web/settings/credentials/telemetry/compaction/fs tools/skills/jobs/subagents。**这是"最小 harness 的官方参考实现"，直接读它比读任何教程都快。**

> ⚠️ **但"32 行"不等于"32 个包"**。沿 `peerDependencies` 展开后实测是 **56 个包**——因为**工具不是叶子**：`dsh-tool-bash` 的 peer 直接要求 `dsh-agent` / `dsh-llm` / `dsh-sandbox` / `dsh-sandbox-policy` / `dsh-system-prompt` / `dsh-user-approval` / `dsh-jobs`；`dsh-tool-fs` 要求 `dsh-attachment` / `dsh-sandbox` / `dsh-user-approval`。**这个"工具拉出一整条依赖链"的事实，是自建时最该记住的成本教训。**

### 2.3 Codex / opencode —— 工程化驱动

- **Codex**（Rust，133,458★，Apache-2.0）：单二进制 + 原生 sandbox（seatbelt/landlock）+ **`app-server` JSON-RPC**。**架构文档最完整**。
- **opencode**（TS，原 `sst/opencode` → `anomalyco/opencode`，224,975★）：**client/server 分离最干净**，TUI 体验标杆。
- **共同模式（2026 被验证最充分的数据模型）**：`Thread / Turn / Item` 三层。
  - `Thread` = 可持久化 / resume / fork 的会话
  - `Turn` = 一次用户请求 + 全部 agent 工作
  - `Item` = 原子 I/O：`agentMessage` / `commandExecution` / `fileChange` / `mcpToolCall` / `reasoning` / `plan`

**为什么值得抄**：它天然支持流式（`item/agentMessage/delta`）、审批（Item 是审批单位）、回滚（`thread/rollback`）、diff 展示。**如果你的数据模型是"messages 数组"，上面每个功能都要重新发明。**

### 2.4 三者定位对比

| 维度 | Claude Code | DSH | Codex/opencode |
|---|---|---|---|
| 核心哲学 | **约束驱动**：靠边界让模型不退化 | **平台驱动**：一切皆插件 | **工程驱动**：数据模型 + 协议 |
| 规模 | 闭源，中等 | 287 包 / 36.8 MB JS | Rust 单二进制 / TS server |
| 最值得抄 | 工具结果上限、失败裁剪、权限三态 | **事件溯源 + surface 投影 + 请求头分离** | **Thread/Turn/Item 模型** |
| 不要抄 | 五层压缩、延迟工具加载 | 287 包插件树、五表面、Typert | 三平台沙箱 runner（DSH 自己写了 ~120 KB 打包产物 + 208 行 Windows ACL 文档） |
| 适合谁 | 想学"怎么约束" | 想学"怎么长成平台" | 想学"怎么工程化" |

---

## 3. 我推荐的架构

### 3.1 总体形态

**推荐：Core 是库，不是进程。CLI 是第一个消费者，不是唯一消费者。**

```
┌───────────────────────────────────────────────────────────┐
│ 消费者层                                                  │
│   CLI (TUI)   │  --json headless  │  Web (SSE)  │  ACP/SDK │
└──────────────────────┬────────────────────────────────────┘
                       │  统一的 AsyncIterable<Event>
┌──────────────────────┴────────────────────────────────────┐
│ Harness Core（纯库，无 IO 假设，可单测）                    │
│                                                            │
│  ┌────────────┐  ┌────────────┐  ┌──────────────────┐     │
│  │ AgentLoop  │  │ ToolRuntime│  │ ContextAssembler │     │
│  │ turn/step  │  │ 流水线+并发 │  │ prompt 装配/裁剪  │     │
│  └─────┬──────┘  └─────┬──────┘  └────────┬─────────┘     │
│        │               │                  │               │
│  ┌─────┴───────────────┴──────────────────┴─────────┐     │
│  │           SessionLog（事件溯源，唯一真相）        │     │
│  │  append(event) → deriveMessages() → 投影          │     │
│  └─────────────────────┬───────────────────────────┘     │
│                        │                                  │
│  ┌─────────────────────┴───────────────────────────┐     │
│  │  LLM Adapter（Provider 接口 + 流 + 重试）        │     │
│  └─────────────────────────────────────────────────┘     │
└───────────────────────────────────────────────────────────┘
                       │
┌──────────────────────┴────────────────────────────────────┐
│ 基础设施：fs / shell / sandbox / approval / storage        │
└───────────────────────────────────────────────────────────┘
```

**三条硬约束**（架构层面的"不可协商"）：

1. **Core 不 import 任何 TUI/Web 代码**。`runTurn(input): AsyncIterable<Event>` 是唯一对外入口。
2. **SessionLog 是唯一真相**。任何"模型看到的东西"都必须能从日志重建。
3. **所有模型可见输入在发送前深冻结**。防止插件偷改导致重试不可复现（DSH 的 `markAgentLoopRequest` 做法）。

### 3.2 核心数据模型（这是最该先定下来的东西）

**推荐：借 DSH 的事件溯源 + Codex 的 Thread/Turn/Item 词汇。**

```typescript
// ===== 三层结构 =====
Thread  = 一个可持久化/可 resume/可 fork 的会话（= DSH 的 Session）
Turn    = 一次用户请求 + 全部 agent 工作
Item    = 原子 I/O 单元

// ===== 事件（append-only，一行一个，落 JSONL）=====
type Event =
  | { type: 'thread/meta';    seq; threadId; cwd; createdAt; parentThread?; forkedAt? }
  | { type: 'turn/start';     seq; turnId; trigger: 'user' | 'steer' | 'resume' }
  | { type: 'item/user';      seq; turnId; text; images? }
  | { type: 'item/agent';     seq; turnId; content: Block[]; stream?: CompactStream }
  | { type: 'item/toolCall';  seq; turnId; callId; name; args; started: boolean }
  | { type: 'item/toolResult';seq; turnId; callId; ok: boolean; content: Block[]; meta? }
  | { type: 'item/reasoning'; seq; turnId; text }
  | { type: 'turn/end';       seq; turnId; reason: 'completed'|'aborted'|'error'|'budget'; error? }
  | { type: 'request/header'; seq; provider; model; tools: ToolSchema[]; config }  // 不含 prompt
  | { type: 'surface/replace';seq; startSeq; endSeq; by: 'compaction'|'image-offload' } // 只遮蔽，不删除
  | { type: 'compaction/start'|'compaction/end'; ... }
  | { type: 'inbox/splice';   seq; target: 'next-step'|'next-turn'; op; messages }
  | { type: 'approval/request'|'approval/decision'; ... }
  | { type: 'item/toolError'; seq; callId; code: 'TOOL_NOT_STARTED'|'TOOL_OUTCOME_UNKNOWN'|'ABORTED_BEFORE_DISPATCH'; text }
```

**为什么这个模型是核心资产**：

| 能力 | messages 数组 | 事件日志 |
|---|---|---|
| resume | ❌ 需要序列化整个数组 | ✅ 重放即可 |
| fork | ❌ 深拷贝 | ✅ 前缀引用 |
| 压缩 | ❌ 信息永久丢失 | ✅ `surface/replace` 只遮蔽 |
| 审计 | ❌ 无法知道发生过什么 | ✅ 全量可查 |
| **eval 回放** | ❌ 不可能 | ✅ **这是 eval 的基础设施** |
| 崩溃恢复 | ❌ 全丢 | ✅ 最后一条事件之后重来 |
| `tail -f` 排障 | ❌ | ✅ |

**成本：约 60 行代码。** 这是全文档性价比最高的建议。

### 3.3 模块边界（6 个模块，不多不少）

```
src/
├── core/
│   ├── session/          # 事件日志 + 投影 + JSONL 持久化 + resume/fork
│   ├── loop/             # turn/step 状态机 + inbox + 取消
│   ├── tools/            # 注册 + 流水线 + 并发 + schema 校验
│   ├── llm/              # Provider 接口 + 流 + 重试 + token 计量
│   └── context/          # system prompt 装配 + 裁剪 + 压缩
├── adapters/
│   ├── llm-openai.ts     # OpenAI 兼容（覆盖国内 90%：DeepSeek/Qwen/GLM/Moonshot/vLLM）
│   └── llm-anthropic.ts  # Claude（thinking + cache_control）
├── infra/
│   ├── fs.ts  shell.ts  approval.ts  sandbox.ts  storage.ts
├── tools/                # 8-12 个硬编码工具
├── surfaces/
│   ├── cli.ts            # TUI
│   └── headless.ts       # --json 事件流
└── index.ts              # runTurn() 导出
```

**刻意不做的事**（在 MVP 阶段）：插件系统、DI 框架、multi-agent 编排、client/server、Web UI、MCP、skills、hooks。

### 3.4 工具集（先 11 个，硬编码；PTC → run_script）

> **更新（2026-11-08）**：`run_script`（PTC）已实现，DeepSeek 11 / LongCat 9。
> 详见 [ADR 0008](design/0008-ptc.md)。下表工具仍要求读用项目内自建。

| 工具 | 关键设计点 |
|---|---|
| `read_file` | offset/limit；超过 25K token 截断并提示用 offset 继续 |
| `write_file` | 需先 read（read-before-write） |
| `edit_file` | **字符串替换，不是 patch**。三条硬检查：已读过 / 精确唯一匹配 / 否则报错并给出最接近的候选 |
| `bash` | **一个工具，不是一个工具族**。超时 300s；成功 >30K 字符 → 落盘给路径；失败 >10K → 只给头尾摘录 |
| `run_script` | **PTC（代码即工具）**：直接跑 JS/Py 小脚本，批量重命名/批量替换省 80% 往返；危险特征继承 bash 审批 |
| `glob` | 结果上限 100 条 |
| `grep` | 结果上限 100 条，给文件+行号 |
| `list_dir` | — |
| `todo_write` | 让模型自己维护计划（**这是提升长任务表现最便宜的手段**） |

**工具定义的 DSL**（用 Zod，从 schema 自动推导 TS 类型）：

```typescript
defineTool({
  name: 'read_file',
  description: `Read a file from disk.
    - Prefer this over bash cat: it handles large files with offset/limit.
    - Always read a file before editing it.`,
  parameters: z.object({
    path:   z.string().describe('Absolute path'),
    offset: z.number().optional().describe('1-based start line'),
    limit:  z.number().optional().describe('Max lines, default 2000'),
  }),
  async execute(args, { signal }) {
    // 只返回声明的形状；output/execute 不上 wire
  },
})
```

**工具描述写作规则**（直接决定可靠性）：
1. **说清"什么时候用"，不只说"是什么"**。
2. **给负面指令**（"prefer this over bash cat"）。
3. **示例 > 形容词**。`user: 2+2 → assistant: 4` 有效；"Be concise" 无效。
4. **失败信息要可操作**（"file not found, did you mean X?"）。

### 3.5 Agent Loop（状态机）

```
IDLE
  │ send(msg) → inbox.next-turn.push
  ▼
TURN_START ─────────────────────────────────┐
  │  claim next-turn batch                    │
  ▼                                           │
STEP_PREPARE                                  │
  │  assemble context (prompt + messages)     │
  │  if tokens > threshold → compact          │
  │  build request → 深冻结 → log header      │
  ▼                                           │
STREAMING                                     │
  │  for await chunk → emit Event             │
  ▼                                           │
STEP_SETTLE                                   │
  │  log item/agent (含 compact stream)       │
  ├─ 无 tool_use → TURN_END ───────────────────┤
  └─ 有 tool_use → TOOL_BATCH                 │
       │  claim next-step 注入点              │
       │  并发执行（上限 10；exclusive 作屏障）│
       │  每个: log started → execute → result │
       └──────────────────────────────────────┘
TURN_END → IDLE
```

**必须实现的 5 个细节**（缺一个都会在真实使用中暴露）：

1. **`next-step` / `next-turn` 双 inbox**：用户中途插话时，决定是"这一步工具跑完就生效"还是"这一轮结束才生效"。
2. **工具 started / result 两段式日志**：崩溃恢复全靠它。未应答调用要补错误结果，且区分三种码：
   - `TOOL_NOT_STARTED` — 没记录为已开始
   - `TOOL_OUTCOME_UNKNOWN` — 已开始但结果未知（只允许只读/幂等重试）
   - `ABORTED_BEFORE_DISPATCH` — 派发前被拒
   **这个区分让模型能正确决策。**
3. **取消保留已流出文本**（不要因为取消而丢弃用户已看到的内容）。
4. **工具并发分类**：`parallel`（只读，可并发）/ `exclusive`（写，需排序屏障）。默认上限 10，`1` = 严格串行。
5. **死循环检测**：同一工具 + 同一参数的 SHA-256 滑窗（crush 的 10/5 窗口，81 行）。

### 3.6 上下文管理（三层梯度，从便宜到贵）

```
第 1 层  落盘（零 LLM 成本，最先做）
   ├─ 工具结果超上限 → 写临时文件 → 上下文只留路径 + 摘要
   └─ 单次结果硬上限（25K token / bash 30K 字符 / glob 100 条）

第 2 层  规则裁剪（零 LLM 成本，第二做）
   ├─ 老工具结果只留头尾（head N + tail M）
   ├─ 图片 offload（老的图片替换为占位符）
   └─ 保留最近 K 轮完整

第 3 层  LLM 摘要压缩（有成本，最后做）
   ├─ 触发：token 用量 > 模型 context limit 的动态比例（不是硬编码 92%）
   ├─ 动作：把老区间替换成一条摘要 → surface/replace（只遮蔽不删除）
   └─ 压缩后重注入：项目说明文件、skill 正文、最近修改的文件
```

**两个必须遵守的约束**：

- **压缩必须能在日志里"被反演"**。用 `surface/replace` 而非删除，否则 eval 回放和审计全部失效。
- **压缩后要重注入关键上下文**。Claude Code 官方文档明确：压缩后要恢复 CLAUDE.md、skill 正文、最近修改的文件。否则模型会"失忆"。

### 3.7 权限与安全（分层，但只做前两层）

```
L0  Approval Policy（1 天，MVP 必做）
    read-only / workspace-write / danger-full-access
    响应: accept / acceptForSession / decline / cancel
    ↑ 这套词汇正在成为事实标准（codex 定义），自己发明名字是纯损失

L1  Workspace 边界（3 天，MVP 建议做）
    ├─ 写路径前缀检查（workspaceRoot 之外拒绝）
    ├─ git worktree / snapshot（可回滚）
    └─ 覆盖 95% 真实风险

L2  真沙箱（可插拔，v2 再做）
    ├─ Docker 容器（跨平台统一，推荐）
    ├─ @anthropic-ai/sandbox-runtime（仅 mac/linux，仍 0.0.81）
    └─ 远程 Linux worker（SSH，Windows 用户的正确答案）

> **更正**：之前文档说"Windows 无等价物"是不准确的 —— **DSH 自己就在 Windows 上实现了 sandbox**（`dsh-sandbox-windows-acl`：ACL restricted-token + Low integrity label，见下方 §3.8）。准确的说法是：**没有跨平台统一方案、Windows 的 OS 原语最难用、且 DSH 自己都只敢报 `partial` enforcement**。所以"别自建"的结论仍成立，但理由是成本而非不可能。
```

**三条安全铁律**：

1. **静默 ≠ 批准**。没收到明确裁决就是拒绝。Claude Code 官方原话：*"staying silent doesn't approve it."*
2. **规则匹配做在结构化参数上，不做在自由文本子串上**。`Bash(command:rm *)` 被 `cd /tmp && rm` 绕过 —— 这是 Claude Code 故意禁用该特性的原因。
3. **沙箱不可用即 fail closed**，且要诚实区分 `full` / `partial` enforcement。

### 3.8 参考实现：DSH 到底有没有 sandbox？（有，而且是三平台）

**答案：有，且是默认开启的。** `dsh-base/cordis.patch.yml` 里所有 CLI 模式默认 `mode: workspace-write` + `approval: ask`，`dsh-sdk-minimal` 则是显式 `mode: danger-full-access`（最小树刻意不带强制）。共 **12 个相关包**，分四层：

| 层 | 包 | 职责 |
|---|---|---|
| **契约** | `dsh-sandbox` | `ctx.sandbox` seam；三档 mode；`SANDBOX_UNAVAILABLE` 文本；升级梯子（read-only → workspace-write → danger-full-access，**只能变宽、一次调用有效、需审批**） |
| **策略** | `dsh-sandbox-policy` | 部署默认 + 每 session 覆盖；`effective = explicit ?? fold(events) ?? default`；切换是**一条事件**，重启后存活；注入到模型 runtime-context |
| | `dsh-permission-presets` | 把 sandbox mode + approval policy 打包成一个用户可选预设（`read-only`/`workspace-write`/`danger-full-access`） |
| | `dsh-user-approval` | 一次性审批 seam；`ask` / `never`；无 answerer 时 fail closed；`never` 在派发前确定性拒绝 |
| ** fencing** | `dsh-fs-sandbox` | `ctx.fs` 后端：read 不拦，mutation 按 mode 拦；`FS_SANDBOX_DENIED` + `[sandbox: ...]` 提示。**这是可信代码里的路径检查，不是内核边界** |
| | `dsh-bash-sandbox` / `dsh-pwsh-sandbox` | 把 `ctx.sandbox` 接到 shell 执行，渲染 denial/enforcement 事实 |
| **OS runner** | `dsh-sandbox-local` | 按平台自动选 runner 并缓存探测结果 |
| | `dsh-sandbox-windows-acl` | Windows 的 ACL restricted-token 实现 |

**三平台 runner（`dsh-sandbox-local` 按 `process.platform` 自动选）**：

| 平台 | runner 链 | 机制 |
|---|---|---|
| Linux | `bwrap` → Landlock | bwrap：只读 host root + 私有 PID namespace + 新 `/dev`；`workspace-write` 加可写 bind + 临时 `/tmp`。Landlock：由 `node-addon-system/landlock-run` 提供，老 kernel ABI 只报 `partial` |
| macOS | `sandbox-exec`（Seatbelt） | allow-default + `(deny file-write*)` + 写允许列表；路径全部 canonicalize（`/tmp` 实为 `/private/tmp`）。**依赖已废弃的 `sandbox-exec`** |
| Windows | ACL restricted-token | `WRITE_RESTRICTED` token + capability-SID allow ACE + 拒绝 `FILE_DELETE_CHILD` + **Low integrity label**；workspace 用确定性 SID，每个 session 用随机私有 temp 目录 `<temp>\dsh-<hash>` + 独立 SID；包在 `KILL_ON_JOB_CLOSE` job 里 |

**几个值得抄的设计**：

- **`full` / `partial` 如实上报**。DSH 明确把 Windows ACL 和老 Landlock 标为 `partial`，而不是假装 `full` —— 消费者可以据此拒绝绝对边界要求的调用。
- **`SANDBOX_UNAVAILABLE` fail closed**。没有可用 runner 时拒绝执行，错误信息直接告诉用户装 bubblewrap / 检查 sandbox-exec / 检查 Windows runner，或改用 `danger-full-access`。**绝不静默无约束运行。**
- **策略词汇只有"文件效果"**（`read-only` 无任何写授权 / `workspace-write` 限 workspace + 平台 temp / `danger-full-access` 绕过）。**明确不管网络、进程可见性、syscall、设备、凭据** —— 这是诚实划边界。
- **fs fence 与 shell fence 共用 `writableRoots`**（canonicalize symlink 后去重），保证两条路径不会圈出不同范围。

**Windows 实现的已知边界**（`dsh-sandbox-windows-acl` README 的 Known Limitations，208 行文档里写得极坦诚）：

- 只限制 **write/delete**；**read、network、process visibility 都不拦**（`WRITE_RESTRICTED` 只与写访问求交），`read-only` 因此还需配一个 read-side policy 才完整。
- NTFS **硬链接**是文件对象别名 → 通过外部 alias 仍可写同一对象（pnpm 安装树里普遍存在，无法简单拒绝）。
- 被别的 AppContainer 工具打上 package SID 的目录，Low-IL 子进程读不了。
- 继承的 **Low 标签会留存**，其它 Low-IL 进程也能写 workspace。
- confined 孙进程的 **piped stdio 不可用**（libuv 命名管道要写权限），`inherit`/`ignore` 可以。
- `read-only` 下 PowerShell 起不来 AppLocker 探针 → 退到 **ConstrainedLanguage**（`Add-Type` / COM / 反射失效）。

> **结论**：跨平台 sandbox 不是"不可能"，是"**没有统一 API、每家都得自己写、且 Windows 只能做到 partial**"。DSH 自己写了 ~120 KB 打包产物 + 大量边界文档才做到这个程度。对从 0 起步的项目，**L0 approval + L1 worktree/snapshot 的性价比仍远高于自建 OS runner** —— 但别再误以为"Windows 没 sandbox"。

---

## 4. 技术栈选型

### 4.1 语言决策矩阵

权重（针对"中国 + solo/小团队 + 2026"）：迭代速度 25% / 生态 20% / 熟悉度 15% / 分发 15% / 性能 10% / 可维护 10% / 中国区可用 5%

| 维度 | TS | Python | Rust | Go |
|---|---:|---:|---:|---:|
| 迭代速度 (25%) | 5 | 5 | 2 | 4 |
| 生态与库 (20%) | 5 | 4 | 2 | 3 |
| 熟悉度 (15%) | 5 | 4 | 2 | 3 |
| 分发体验 (15%) | 3 | 2 | 5 | 5 |
| 性能与启动 (10%) | 3 | 2 | 5 | 4 |
| 可维护性 (10%) | 4 | 3 | 3 | 4 |
| 中国区可用 (5%) | 4 | 4 | 4 | 4 |
| **加权** | **4.35** | **3.65** | **2.95** | **3.80** |

**结论：TypeScript 4.35 > Go 3.80 > Python 3.65 > Rust 2.95。**

**但注意 Go 排第二**：如果你已经是 Go 团队，**0.55 的分差远小于换语言的真实成本**。Rust 的 2.95 是给"分发即产品"场景的，不是给"我想做个 harness"的。

**生态证据**：Top 20 harness 里 **12 TS、4 Rust、2 Go、2 Python**。TS 是 harness 的默认语言。

### 4.2 关键库选型

| 领域 | 推荐 | 理由 | 陷阱 |
|---|---|---|---|
| **LLM 访问** | **自写 ~200 行 Provider 接口** + `openai` SDK（OpenAI 兼容族）+ `@anthropic-ai/sdk` | 覆盖国内 90%（DeepSeek/Qwen/GLM/Moonshot/vLLM 全是 OpenAI 兼容）；**不要用 Vercel AI SDK** | Vercel AI SDK 会抽象掉 provider 特异字段（`reasoning_content` / thought signature 要走 `providerOptions`）；多 provider 抽象 = 每个 provider 的 bug 你都要在抽象层复现一遍 |
| **Schema** | **Zod 4** | 从 schema 推导 TS 类型，工具定义最舒服 | MCP 外部 schema 用 `ajv` |
| **TUI** | `readline` + ANSI（MVP）→ 需要面板再加 **Ink 8** | Ink 的坑：repaint 成本、**丢失 scrollback**、只能做面板不能做全屏 | 不要自己写 TUI 框架 |
| **CLI 参数** | `commander` 15 | — | — |
| **Web UI** | `hono` + SSE（v1.5 再做） | 不用 Next | 不要一开始做 Web |
| **存储** | **JSONL（手写，零依赖）** → 需要检索再加 `better-sqlite3` | JSONL 是**权威**存储；SQLite 只做索引/FTS5 | `better-sqlite3` 需 native build，**架构上必须支持降级到纯 JSONL** |
| **PTY** | `node-pty` 放 **optionalDependencies** | 装不上不阻断主流程（最重要的一条对策） | Windows 上 native build 是主要痛苦来源 |
| **MCP** | `@modelcontextprotocol/sdk`（v1.5 再做） | MCP 已由 AAIF/Linux Foundation 托管，赢下 tool 层 | 工具 <20 个时全量注入比延迟加载更简单 |
| **测试** | `vitest` | **mock 掉模型，断言事件序列**（毫秒级、100% 稳定） | — |
| **Eval** | `promptfoo` | 只有"模型质量"回归才用它（慢、贵、不稳定） | 不要自研 eval 框架 |
| **DI/插件** | **MVP 不用**；要读 `cordis` 源码理解设计 | 一套完整世界观 + 学习成本，换来"真能长成平台" | 6 个月后的你才需要 |

### 4.3 完整依赖清单（方案 B，可发布的开源 harness）

```json
{
  "type": "module",
  "engines": { "node": ">=24" },
  "bin": { "harness": "./dist/cli.js" },
  "dependencies": {
    "openai": "7.53.0",
    "@anthropic-ai/sdk": "1.6.0",
    "zod": "4.6.7",
    "commander": "15.0.0",
    "picocolors": "1.1.1",
    "@clack/prompts": "1.8.1",
    "dotenv": "18.0.9",
    "yaml": "2.9.1"
  },
  "optionalDependencies": {
    "node-pty": "1.1.0",
    "better-sqlite3": "13.0.3"
  },
  "devDependencies": {
    "typescript": "7.0.2",
    "tsup": "9.0.0",
    "vitest": "5.1.0",
    "promptfoo": "0.125.1",
    "@types/node": "24.x"
  }
}
```

**方案 A（MVP，2–3 周，5 个依赖）**：

```json
{
  "dependencies": {
    "openai": "7.53.0",
    "zod": "4.6.7",
    "picocolors": "1.1.1",
    "commander": "15.0.0",
    "dotenv": "18.0.9"
  },
  "devDependencies": { "typescript": "7.0.2", "tsx": "4.23.15", "vitest": "5.1.0", "@types/node": "24.x" }
}
```

### 4.4 "如果选 X，你必须接受 Y"

| 选择 | 必须接受 |
|---|---|
| TypeScript | Node 启动延迟（150–350ms）、native 模块跨平台构建矩阵、ESM/CJS 撕裂、Windows 路径与信号差异 |
| Python | 分发是硬问题（必须上 `uv`）、asyncio 一路到底、别指望单二进制 |
| Rust | 开发速度 1/3、自己写 SSE 解析和 tool-call 增量拼装、每次改 prompt 等 40 秒编译 |
| Go | LLM SDK 生态薄（Anthropic 要自己写）、JSON Schema 类型推导弱；换来 Bubble Tea + 单二进制 |
| Ink | repaint 成本、丢失 scrollback、只能做面板 |
| Docker 做 sandbox | 用户必须装 Docker、Windows 要 WSL2、冷启动 +200ms |
| JSONL only | 无法快速检索历史 session |
| cordis / DI | 完整世界观 + 学习成本 |

---

## 5. 开发路线图

### 阶段 0：地基（第 1 周）—— 目标：一个能跑的 100 行 loop

| 任务 | 验收标准 |
|---|---|
| 项目骨架 | `pnpm` + ESM + tsconfig(NodeNext) + vitest 能跑 |
| **最小 loop** | `while` + `chat.completions.create` + 无 tool_calls 则 break + 结果回灌。**不加任何抽象。** |
| 1 个工具：`bash` | 能执行命令并回灌结果 |
| 流式输出 | 逐 token 打印 |

**里程碑**：`harness "列出当前目录的文件"` 能跑通。

> **不要在这一步加抽象。** 先跑通，再抽象。`learn-claude-code` s01 就是这个。

### 阶段 1：MVP（第 2–4 周）—— 目标：日常可用，2000 行以内

| 任务 | 验收标准 | 优先级 |
|---|---|---|
| **事件日志 + JSONL 持久化** | 每个 session 一个 `.jsonl`，一行一事件；`resume` 能恢复 | ⭐⭐⭐⭐⭐ |
| **`deriveMessages()` 投影** | 从日志算出 messages（先只做 `append`，不做 `replace`） | ⭐⭐⭐⭐⭐ |
| **8 个工具 + PTC** | read/write/edit/bash/glob/grep/list_dir/todo_write；**`run_script`(PTC) 已提前实现（11 个）** | ⭐⭐⭐⭐⭐ |
| **工具结果上限 + 落盘** | 25K token / bash 30K 字符 / glob 100 条 | ⭐⭐⭐⭐⭐ |
| **权限 L0** | read-only / workspace-write / danger-full-access 三态 + 一次性审批 | ⭐⭐⭐⭐ |
| **双 inbox** | `next-step` / `next-turn` 能区分 | ⭐⭐⭐⭐ |
| **`--json` headless 模式** | 输出 JSONL 事件流 | ⭐⭐⭐⭐ |
| **工具 started/result 两段式** | 崩溃恢复能识别未应答调用并补错误 | ⭐⭐⭐⭐ |
| **死循环检测** | SHA-256 滑窗 10/5 | ⭐⭐⭐ |
| **压缩第 1+2 层** | 落盘 + 规则裁剪（不调 LLM） | ⭐⭐⭐ |
| **TUI 基础** | readline + ANSI 着色 + 中断（Ctrl-C） | ⭐⭐⭐ |

**里程碑验收**（三个都要过）：
1. 跑一个真实任务（"给这个项目加一个 XX 功能"），30 轮以上不崩。
2. 中途 Ctrl-C 后 `--resume` 能继续，且模型知道刚才发生了什么。
3. `--json` 输出的 JSONL 能 `jq` 处理，且能作为 eval 的回放输入。

> **`--json` 模式从第一天就有。** 这一个开关同时给你：CI 集成、脚本化、eval 基础设施、第三方 SDK。实现成本极低（复用事件流序列化），没有它的项目后期都要补，且补起来很痛。

### 阶段 2：v1（第 2–3 个月）—— 目标：可发布的开源 harness

| 任务 | 说明 |
|---|---|
| **`surface/replace`** | 压缩改成"只遮蔽不删除"，让审计和 eval 回放成立 |
| **LLM 摘要压缩** | 第 3 层；阈值绑定模型 context limit，不硬编码 |
| **请求头/请求体分离** | `request/header` 只记 config+tools；prompt 走 in-history 追加 → **KV cache 命中率** |
| **重试先落盘** | 在等待退避之前进日志 |
| **子 agent** | 单向单次（输入 prompt → 输出一条摘要），**从子 agent 工具集移除"创建子 agent"** |
| **工作区指令文件** | `AGENTS.md` / `CLAUDE.md` 类，启动时注入，压缩后重注入 |
| **MCP client** | 唯一的"插件"通道 |
| **git worktree / snapshot** | L1 安全边界 |
| **TUI 面板** | Ink 只做面板（token 用量、todo、工具调用折叠） |
| **测试体系** | vitest mock 模型断言事件序列 + promptfoo 质量回归 |

**里程碑**：能被另一个人在 5 分钟内装好并完成一个真实任务；README 有 30 秒 demo。

### 阶段 3：v1.5（第 4–5 个月）—— 目标：分发 + 集成

| 任务 | ROI |
|---|---|
| **ACP server mode** | ⭐⭐⭐⭐⭐ **~3 天成本，自动进 Zed + JetBrains agent 列表**（ACP Registry 2026-01-28 上线） |
| **Web UI（hono + SSE）** | ⭐⭐⭐ 把 `runTurn` 的事件流接到浏览器 |
| **Skill 目录** | ⭐⭐⭐ 渐进披露：目录 → 按需加载正文 |
| **Hooks（3 个）** | ⭐⭐⭐ PreToolUse / PostToolUse / UserPromptSubmit（退出码 0/2/其他） |
| **SQLite 索引** | ⭐⭐ 历史 session 检索 + token 记账 |

**里程碑**：在 Zed 里选中你的 agent 能跑起来。

### 阶段 4：v2（第 6–12 个月）—— 目标：生产级（**有真实需求再做**）

- 真沙箱（Docker / 远程 worker，**三选一，不要全做**）
- OpenTelemetry（trace = 一次 turn 的完整事件树）
- 插件系统（**先读 cordis 源码，再决定抄不抄**）
- 多 surface 共用一棵树（bundle/patch 体系）

> **进度更新（2026-11-08）**：PTC 已提前从 v2 提到前面并按用户里程碑 P1 完成 —
> 落地为 `run_script` 工具，见 [ADR 0008](design/0008-ptc.md)。但"v2 的 PTC"原本指
> 独立的**沙箱执行器 + 可移植名检查 + SDK 子派发**（DSH 那种全程夹持的完整形态），
> 我们的 `run_script` 是它的「轻量第一形态」，仍复用了 bash 的审批链而非 OS 级沙箱。
> v2 若真做沙箱再在此升级为完整执行器。

> **警告：90% 的项目死在从 v1 直接跳 v2 的路上。** 每一项都要有真实需求驱动。

### 5.5 时间成本现实检查（每周 20 小时有效编码）

| 周期 | 你能达到的水平 |
|---|---|
| **1 周** | 能跑但不健壮：单 provider、内存 messages 数组、3 个工具串行、无审批无沙箱无日志。**demo 级：20 轮后上下文爆掉，进程崩了全丢。** |
| **1 个月** | **日常可用（最现实的 MVP 目标）**：事件日志 + 投影 + JSONL 落盘 + 工具集 + 双 inbox + 两档权限 + 剪枝压缩。长任务能跑几小时，崩溃能恢复。 |
| **3 个月** | 接近 DSH 的结构完整性：`surface/replace` + 摘要压缩 + 重试落盘 + in-history prompt + 子 agent + 技能 + MCP + Web UI。 |
| **1 年以上** | 才碰五表面共用一棵树、client 模块 HMR、格式迁移链、三平台 OS 沙箱、完整 PTC 执行器（轻量 `run_script` 已提前于里程碑 P1 落地）。 |

---

## 6. 陷阱清单

### 6.1 必须避开的 9 个过度设计

| # | 陷阱 | 为什么错 | 证据 |
|---|---|---|---|
| 1 | **过早 multi-agent 编排** | 收益要等有真实用户才显现；先有单 agent 的正确上下文管理 | `mini-swe-agent` 100 行 >74% SWE-bench |
| 2 | **过早插件系统 / DI 框架** | 6 个月后的你才需要；DSH 为此付出 287 包的复杂度 | DSH 287 包 vs `sdk-minimal` 32 个 id 行（peer 闭包 56 包） |
| 3 | **自研 agent 编排 DSL / 节点图** | 把 LLM 调用用 if-else 串起来不叫 agent | Anthropic 官方立场：先用 API |
| 4 | **一次到位五层压缩** | 前两层（落盘 + 裁剪）零 LLM 成本解决大部分问题 | Claude Code 五层是多年演化的结果 |
| 5 | **跨平台自建 sandbox** | 没有统一 API、Windows OS 原语最难用；DSH 自己写了三平台 runner 也只敢在 Windows 报 `partial`，还有一堆已知边界（硬链接、read 不限制、network 不限制） | `dsh-sandbox-windows-acl` 208 行 Known Limitations；`sandbox-runtime` 仅 mac/linux |
| 6 | **延迟工具加载 / ToolSearch** | 工具 <20 个时全量注入更简单更快 | 那是为"大量 MCP server"场景 |
| 7 | **classifier 式 auto 权限模式** | 需要额外模型调用做裁决，成本复杂度都高 | 等有真实用户再加 |
| 8 | **为"未来 100 个工具"设计命名空间** | 工具面是长出来的，不是设计出来的 | — |
| 9 | **一开始做 client/server** | 你会花两周调协议序列化，而 core 还没跑通 | 先库后 server（codex/opencode 的实际顺序） |

### 6.2 六个"看起来对但其实错"的直觉

| 直觉 | 实际 |
|---|---|
| "压缩阈值设 92%" | ❌ 硬编码是陷阱。阈值绑定模型 context limit（1M 模型约 96.7%） |
| "工具失败就把完整错误给模型" | ❌ 失败信息应**裁剪**（头尾摘录、不给路径），成功大结果才给路径 |
| "用 diff/patch 做编辑更准确" | ⚠️ 权衡。Claude Code 用 str-replace（token 效率+可靠性），Codex 用 patch。**先抄 str-replace** |
| "权限规则用子串匹配 bash 命令" | ❌ `cd /tmp && rm` 可绕过。**规则做在结构化参数上** |
| "上下文越多越好" | ❌ context rot。无关信息主动降低表现 |
| "多 provider 抽象越早越好" | ❌ 每个 provider 的 bug 都要在抽象层复现一遍。**先做 2 个** |

### 6.3 三个"必须现在就想清楚"的问题

1. **压缩后的信息如何反演？** → 用 `surface/replace`，不要删除。
2. **崩溃后模型怎么知道刚才发生了什么？** → 工具 started/result 两段式 + 三种错误码。
3. **如何保住 KV cache？** → 任何逐轮变化的状态都不能进消息流前部。

---

## 7. 差异化：你该做什么产品

**残酷事实**：模型厂商都自己下场做通用 CLI —— Qwen（`qwen-code` 29,048★）、智谱（`ZCode` 8,522★）、DeepSeek（`deepseek-harness` 274,709★）。**"又一个通用 CLI"没有出路。**

**两极分化，中间地带没有赢家**：

- 极简端：`learn-claude-code` 79,986★ —— "Bash is all you need"
- 平台端：`deepseek-harness` 274,709★ —— "Everything is a Plugin"
- **"30 工具 / 20 插件 / 5 层抽象"的中间地带，无一进 Top 20**

**可选方向**：

| 方向 | 说明 |
|---|---|
| **垂直场景 harness** | 不是通用编码，而是"小说创作"（你已有的 `inkos`）、"论文"、"数据分析" —— 工具集和 prompt 为场景深度定制 |
| **自用工具** | 最诚实的目标：做一个自己每天用的 harness，能改、能调、能长 |
| **协议层搭车** | 核心保持极简，但做好 ACP + MCP → 免费进入 IDE 生态 |
| **教学/开源影响力** | 把架构写得比代码好（DSH 的 README 有 16 万行，与代码同量级） |

---

## 8. 立即可执行的下一步（本周）

```bash
# 1. 建项目
cd C:\Users\liangyuan\code\llm-harness
pnpm init
# 手工设置 "type": "module", "engines": {"node": ">=24"}

# 2. 装 5 个依赖
pnpm add openai zod picocolors commander dotenv
pnpm add -D typescript tsx vitest @types/node

# 3. 读这两个文件（比任何教程都快）
#    DSH 官方最小树 —— 32 行 id，看清一个 harness 最少需要什么
#    C:\Users\liangyuan\.dsh\profiles\node_modules\@deepseek-ai\dsh-sdk-minimal\cordis.patch.yml
#    DSH 完整树 —— 看清生产级 harness 的边界
#    C:\Users\liangyuan\.dsh\profiles\node_modules\@deepseek-ai\dsh-base\cordis.patch.yml
```

**第一周的三个具体产出**：

1. `src/loop.ts` — 100 行 bash-only loop（**无抽象**）
2. `src/tools/bash.ts` — 第一个工具，含超时和输出上限
3. `docs/decisions/0001-data-model.md` — **把 §3.2 的事件模型定下来**（这是最难改的决策，先写清楚）

**第 1 周结束时的自检**：能不能用一句话说清"我的日志里有哪些事件类型，每个解决什么问题"？说不清就是还没想明白，别写代码。

---

## 附录：三份详细调研

| 文档 | 内容 | 规模 |
|---|---|---|
| [`research/dsh-architecture.md`](research/dsh-architecture.md) | DSH 287 包逐子系统解剖：插件模型/loop/session/工具/LLM/prompt/压缩/权限沙箱/多agent/agent-team/客户端拆分 + MVP 子集与 peer 闭包分析 + 成本核算 | 626 行 |
| [`research/claude-code-and-prior-art.md`](research/claude-code-and-prior-art.md) | Claude Code 架构还原 + 工具设计教训 + 上下文管理 + 权限 + 8 个开源复刻对比 + 10 条第一性原理 | 574 行 |
| [`research/ecosystem-and-tech-stack.md`](research/ecosystem-and-tech-stack.md) | GitHub 生态全景（全部 star 实测）+ 语言权衡 + 9 类关键库逐一评估 + 决策矩阵 + 3 套方案 + 趋势判断 | 599 行 |

**证据分级**（三份文档统一遵守）：`【源码】` 直接读到源文件 / `【官方文档】` 官方明确陈述 / `【社区推断】` 逆向分析未交叉验证。
