---
title: 从零手写 Agent Harness：揭秘 witness 智能体基座的架构设计与 10 条硬核避坑实录
summary: 拒绝玩具级 ReAct Demo，本文深度复盘自主研发的 Agent Harness（witness）的生产级架构设计。文章从 Anthropic 第一性原理“Harness = 工具面 + 上下文管理”切入，深入拆解事件溯源（Event Sourcing）日志与消息投影渲染、KV Cache 友好的提示词装配、PTC（编程式工具调用）降本 80% 的实战细节、文件并发细粒度路径读写锁，以及真正可用的人机协同“运行时插话（Live Steering）”机制；最后倾囊相授在 DeepSeek 与 LongCat 真实 API 调用中踩坑换来的 10 条核心避坑经验。
tags: [人工智能, AI Agent, 系统架构, 大模型, TypeScript, 深度实践]
---

# 从零手写 Agent Harness：揭秘 witness 智能体基座的架构设计与 10 条硬核避坑实录

在过去一年多里，随着大模型推理与代码生成能力爆发，市面上充斥着大量套壳的 Agent 框架。许多教程里，开发者几十行代码套个 Prompt 就能跑出一个能够调工具的 Demo。

但一旦进入严肃的复杂工程场景（如自动化代码重构、跨文件批量任务、长时间自主排障）：
* **上下文雪崩**：中间工具输出迅速撑爆上下文，压缩历史后丢了系统设定，或者直接历史分叉；
* **并发读写混乱**：并行执行工具时，文件被脏写或覆盖；
* **多轮往返耗尽 Token**：改 10 个文件要交互 10 次，80% 的费用与耗时浪费在通信往返上；
* **人只能干看着**：Agent 跑偏时无法打断介入，按 Ctrl+C 直接全部终止。

Anthropic 官方对 Harness 曾给过最精准的定义：
> *"Claude Code is the layer around the model that provides the tools and manages the context the model sees. **This surrounding layer is what the term agentic harness refers to.**"*  
> （Agent Harness 是包裹在模型外层、专门负责提供工具和管理上下文的基座系统。）

为了摆脱重度封装框架的黑盒限制，我们完全从 0 手写了专属于自己的轻量高性能智能体宿主——**witness-harness**（TypeScript + Node 22，支持 DeepSeek 与 LongCat-2.5 双 Provider、TUI 状态栏交互与 Headless 流式调度）。

本文将结合 `witness-harness` 的架构演进与 ADR（架构决策记录），系统揭秘一套高可靠 Agent Harness 的骨架搭建与真实踩坑实录。

---

## 一、第一性原理：Agent Harness 到底该管什么？

在动手写代码前，必须厘清模型与 Harness 的权责边界：

```
┌─────────────────────────────────────────────────────┐
│  模型 (LLM)        ← 智能在模型内部，不在代码逻辑里  │
├─────────────────────────────────────────────────────┤
│  Harness 基座      ← 真正的系统工程护城河           │
│  ├─ 工具契约：模型能做什么（Read / Write / Bash / PTC） │
│  ├─ 上下文管理：模型能看到什么（组装 / 裁剪 / 投影）    │
│  ├─ 权限防护：模型被允许做什么（三态权限：Allow/Ask/Deny）│
│  └─ 调度闭环：Gather → Act → Verify → Steer          │
├─────────────────────────────────────────────────────┤
│  外壳交互          ← TUI 状态栏 / CLI Headless / IDE │
└─────────────────────────────────────────────────────┘
```

**核心认知**：模型是非确定性的，Harness 的全部工程价值，就是**用确定性的系统工程，确保非确定性的模型在有限的上下文窗口里持续产出正确结果**。

我们提炼出 Harness 的四条铁律：
1. **Agency 在模型里**：不要用大量死板的 `if-else` 状态机伪造智能，Harness 的职责是提供高质量工具与清晰的观察反馈；
2. **Context 是有限且会腐烂的消耗品**：噪声越多，模型注意力分散越严重（Context Rot）；
3. **稳定前缀（Prefix Stability）高于一切微优化**：前缀频繁变化会导致服务端的 **KV Cache 彻底失效**，延迟与开销暴增数倍；
4. **权限必须由代码强制拦截**：在 Prompt 里写“请不要删除数据库”毫无保障，必须由 Harness 在派发前做语法断言与权限拦截。

---

## 二、witness 核心架构演进与设计解密

```mermaid
flowchart TD
    subgraph UI ["交互与接入层"]
        TUI[TUI 状态栏交互界面]
        Headless[Headless JSONL 事件流]
    end

    subgraph CoreLoop ["AgentLoop 调度核心"]
        Inbox["双队列收件箱 (Next-Step / Next-Turn)"]
        Steering["运行时插话 (Live Steering)"]
        Loop["AgentLoop (单执行循环)"]
        PathLock["细粒度文件路径读写锁 (PathLock)"]
        LoopDetector["SHA-256 滑窗死循环熔断"]
    end

    subgraph ContextEngine ["上下文与存储引擎"]
        EventLog["Append-only JSONL 事件日志 (唯一事实源)"]
        Projection["消息投影 deriveMessages()"]
        Compaction["两层压缩: 结果落盘 + 头尾裁剪 + 孤儿保护"]
    end

    subgraph ToolPlane ["工具执行面"]
        FS[读写/编辑/搜索]
        PTC["PTC 编程式工具 (run_script)"]
        BashTool["受控 Bash (顶层语法重写)"]
        MCP["MCP 协议服务集成"]
    end

    UI <--> CoreLoop
    CoreLoop --> ContextEngine
    CoreLoop <--> ToolPlane
    ContextEngine -.->|稳定前缀 + 动态投影| CoreLoop
```

### 1. 放弃 `messages[]`：事件溯源（Event Sourcing）与投影渲染

大部分初学者框架直接在内存维护一个 `messages` 数组，遇到上下文溢出就直接修改或清空旧数组。这会导致致命后果：**压缩后无法审计溯源、重试导致历史分叉、崩溃后无法断点恢复**。

在 `witness` 中，我们严格践行**事件溯源**：
* **唯一真实源**：磁盘上追加写入的 `.harness/sessions/<id>.jsonl` 事件流，记录每一个原子事件（`turn_start`、`step_start`、`tool_call`、`tool_end`、`turn_end`）；
* **模型可见历史是“投影（Projection）”**：模型看到的不是日志本身，而是运行时通过纯函数 `deriveMessages()` 动态计算出来的视图；
* **无损压缩**：对历史工具结果压缩时，只在投影层做替换（`surfaceOp: replace`），底层的全量执行证据永不丢失。随时可以通过 `--resume <id>` 恢复现场，或回放给评测器重放。

### 2. 提升 80% 往返效率的利器：PTC（Programmatic Tool Calling）

如果让 Agent 批量处理 20 个代码文件，传统方式是调用 20 次 `read_file` 和 20 次 `write_file`，发生 40 次网络通信往返，极耗 Token 且容易中途迷失。

`witness` 引入了 **PTC（编程式工具调用）** 模式——`run_script` 工具：
* 赋予模型直接生成轻量 Node.js / Python 脚本并在受控环境中执行的能力；
* 模型可以用一段脚本完成复杂的文件批量检索、正则替换、依赖分析，然后只将汇总结果回传给上下文；
* 配合安全审核，让脚本继承与 Bash 相同的安全拦截规则，在极度安全的前提下**降低了 80% 的往返耗时**。

### 3. 并发安全基石：细粒度路径读写锁（PathLock）

支持并发工具调用时，最危险的莫过于一个线程在写、另一个线程在读同一个文件。

`witness` 内置了路径锁服务（`PathLock`）：
```typescript
// pathlock.ts 核心概念
export class PathLockManager {
  private locks = new Map<string, 'read' | 'write'>();
  
  // Windows 大小写不敏感安全规范化
  private norm(filePath: string): string {
    return path.resolve(filePath).toLowerCase();
  }

  async acquireWrite(filePath: string): Promise<IDisposable> {
    const key = this.norm(filePath);
    // 互斥等待队列，排队获取写锁...
  }
}
```
* **读写互斥，读读共享**：多工具并行读允许，写操作严格互斥排队；
* **跨平台防呆**：Windows 文件系统对大小写不敏感，若不调用 `toLowerCase()` 规范化路径，`App.ts` 和 `app.ts` 将轻松绕过互斥，导致脏读脏写。

### 4. 真正可用的打断：运行时实时插话（Live Steering）

传统的 Agent 一旦发起运行就锁死终端，按 Ctrl+C 只能暴力强杀。但很多时候，用户看到 Agent 输出思考链时，发现它想偏了，希望能**在不终止会话的情况下把它拉回正轨**。

`witness` 实现了基于**双收件箱（Dual Inbox）**的 Live Steering：
* **Next-Step 收件箱**：用户在运行中敲入的反馈不会被丢弃，而是排入下一步队列；
* **即时感知**：当本轮工具执行完成、模型准备下一轮思考时，优先合并用户的插话修正，直接把方向纠正过来；
* **避免控制台死锁**：绝不随意使用 `readline.pause()`，防止标准输入被挂起从而击穿实时插话。

---

## 三、上下文工程：如何让长任务稳定跑 50 轮不崩溃？

### 1. 成功落盘给路径，失败裁剪保头尾

这是从优秀工程实践中提炼的核心哲学：
* **工具执行成功且内容过大（如 >30K 字符）**：切忌直接全部灌入上下文！应该将结果自动写入 `.harness/tmp/` 磁盘缓存，只给模型返回生成文件的路径及概要，需要精细查看时再由模型按需读片（Range Read）；
* **工具执行失败**：严禁无脑全量回传海量报错堆栈，只保留异常的**头尾关键信息**（如前 10 行 + 后 20 行）。因为失败的垃圾信息不仅占空间，还会诱导模型在同一错误中反复碰壁。

### 2. 压缩时防止“工具孤儿”（Tool Orphan Protection）

在做历史对话窗口滑动截断（Compaction）时，最常见的 Bug 是：**截断点恰好落在一组并行工具调用的中间**。
* 结果：上下文里留下了一个 `role: "tool"`，但它对应的 `role: "assistant"` 的 `tool_calls` 被切掉了；
* 严重后果：OpenAI / DeepSeek / LongCat API 会直接报错 400（`tool_call_id not found`），导致整个会话永久损坏。
* **对策**：截断算法必须以“完整轮次（Turn）”或“完整的 Assistant-Tools 组”为最小原子单位进行整体遮蔽。

### 3. SHA-256 滑窗死循环熔断

模型有时会陷入在原地反复执行同一个命令的病态循环（如反复执行相同参数的 `ls` 或 `git status`）。

`witness` 采用了哈希滑窗检测算法：
* 维护近 10 步工具调用的 `SHA-256(action_name + args)` 滑动窗口；
* 当检测到同一签名在窗口内重复触发超过阈值（如 5 次），Harness 会主动阻断执行，并强制注入 Observation：“*检测到操作在原地死循环，请立即复盘更替策略或向用户求助*”，彻底打破幻觉闭环。

---

## 四、真实 API 调用中踩坑换来的 10 条硬核避坑实录

在对接真实 Provider（如 DeepSeek-Flash、LongCat-2.5）以及编写端到端测试时，我们遭遇了大量只在生产环境才会暴露的隐藏暗礁：

### 1. Tool Call 的 `name` 缺失陷阱
* **现象**：适配层返回扁平化的 `{id, name, arguments}`，经过多层转换器后 `name` 变成空字符串。DeepSeek 容忍了该空值，但 LongCat 严格校验，直接报 `Cannot resolve tool name for tool_call_id`。
* **对策**：工具返回消息构造时，严格补齐 `name` 字段，杜绝隐式假设。

### 2. Headless 运行完成后进程不退出（挂起 300 秒）
* **现象**：CLI 使用 `--print` 或 `--json` 处理单次任务，明明输出已完成，终端却依然死挂着，直到 300 秒后才退。
* **根因**：OpenAI 官方 SDK 内部的 HTTP Agent 开启了 Keep-Alive Socket 连接池，挂起的空闲 TCP 句柄阻碍了 Node.js 事件循环退出。
* **对策**：Headless 模式在消费完成且落盘后，必须显式调用 `process.exit(0)` 主动释放。

### 3. Bash 命令替换分号破坏字符串
* **现象**：为了安全执行，将命令里的 `;` 强制替换为 `&&`，结果破坏了 `python -c "import a; print(b)"` 等正常内联脚本。
* **对策**：实现状态机识别引号逃逸，只替换**最顶层且不在引号/括号内**的危险分隔符。

### 4. 统计 Usage 恒为 0 的乌龙
* **现象**：开启流式响应后，无论怎么跑，Token Usage 全是 0。
* **根因**：Provider 将 Usage 挂在最后一个带有 `choices: []` 的收尾 Chunk 上。如果代码里写了 `if (!chunk.choices.length) continue;`，就会恰好把携带统计信息的 Chunk 当作无效数据跳过。
* **对策**：先读取顶层 Usage 状态，再进入 Choice 守卫。

### 5. Windows 路径大小写绕过读写锁
* **现象**：并发写文件时偶尔仍然产生脏写。
* **根因**：Windows 文件系统路径不区分大小写，模型并行调用 `write(file.ts)` 和 `write(FILE.ts)`，哈希 Key 不同导致锁失效。
* **对策**：所有进入锁与沙箱判定的路径，必须统一 `path.resolve(p).toLowerCase()` 规范化。

### 6. MCP 工具名带斜杠导致 API 400
* **现象**：挂载 MCP 服务后，工具名为 `mcp/server/tool_name`，调用时模型直接报错 400。
* **根因**：OpenAI 协议对工具函数名的正则约束为 `^[a-zA-Z0-9_-]+$`，斜杠是极其隐蔽的非法字符。
* **对策**：统一清洗并用双下划线打平命名：`server__tool_name`。

### 7. 不要硬编码 `max_tokens`
* **根因**：不同厂商、不同模型的上下文上限与最大输出配额差异极大（如 4K、8K、64K）。在请求中强行写死一个较小的 `max_tokens` 会人为截断模型的复杂思考与长代码产出。
* **对策**：不要主动在通用请求里写死 `max_tokens`，交由 Provider 默认处理；当检测到 `finish_reason === "length"` 时，在 Harness 中给出明确的截断告警。

### 8. `rl.pause()` 是实时插话的隐形杀手
* **根因**：为了避免终端杂乱，很多人会在执行工具时调用 `readline.pause()`。这会导致标准输入不再被消费，用户敲入的插话必须等到整轮任务完全停止才会读到，实时打断彻底失效。
* **对策**：保持输入流始终处于活动监听状态，通过状态位分流输入目的。

### 9. 环境变量与 Mock 测试的“真假 key 防呆”
* **教训**：重构环境变量名（如将 `DEEPSEEK_BASE_URL` 重构为通用 `HARNESS_BASE_URL`）后，自动化测试可能意外读取到开发机本地的真实 `.env`，疯狂消耗真实 Token 甚至造成数据误操作。
* **对策**：测试启动前清空内存中的所有真实 API Key 变量，严格隔离 Mock 测试环境。

### 10. 新建文件透明度追踪
* **现象**：模型在任务排查过程中，常常会在工作区偷偷新建测试脚本和临时文件，任务结束后留下一堆垃圾文件。
* **对策**：Harness 在单轮任务结束时，比对文件快照，主动 emit `files_created` 事件并在状态栏高亮展示：“*⚑ 本轮新建 N 个文件（未自动清理）*”，将环境可见性完全移交给开发者，只提示、不越权。

---

## 五、总结与展望

构建高效可靠的智能体系统，本质上是一场**模型认知能力**与**现代系统工程**的双向奔赴：

* 没有深度的模型推理，Agent 走不出两步就会失去方向；
* 但缺乏严密健壮的 Agent Harness，哪怕拥有最强模型，也会在死循环、上下文腐烂、脏读脏写中败下阵来。

从纯粹的单执行循环，到**事件溯源、消息投影、PTC 提效、细粒度路径读写锁，再到人机无缝协同的 Live Steering**——一套成熟的 Agent Harness，正在成为 AI 原生时代里智能体与宿主系统之间最不可或缺的“操作系统微内核”。
