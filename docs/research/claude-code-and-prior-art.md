# Claude Code 架构与开源复刻：给从 0 造 harness 的人

> 调研时间：2026-11-06。所有 star 数、语言体积均由 GitHub REST API 实时查询；源码结论标注了文件与行号。
> 本文区分三种证据等级，请按等级采信：
>
> - **【源码】** — 我直接读到了对应源文件/官方文档原文
> - **【官方文档】** — Anthropic 官方文档明确陈述
> - **【社区推断】** — 来自逆向分析文章，未经源码交叉验证，标注为"推断"

---

## 0. 先说结论

Claude Code 的 harness 核心是一个**单线程 while 循环 + 一组字符串级工具 + 多层上下文裁剪 + 一层规则式权限**。它的复杂度不在循环里，而在循环**周围**：上下文预算、权限裁决、子 agent 隔离、prompt 前缀稳定性。真正的工程投入几乎全在"如何让同一个模型在 200K token 里不退化"。

Anthropic 自己在文档里给出了 harness 的定义【官方文档】：

> "Claude Code is the layer around the model that provides the tools and manages the context the model sees. **This surrounding layer is what the term agentic harness refers to.**"
> — <https://code.claude.com/docs/en/how-claude-code-works>

这句话是整个调研的锚点：**harness = 工具面 + 上下文管理**，不是编排框架。同一份文档把 agentic loop 拆成三阶段：**gather context → take action → verify results**，并强调这三阶段是"blend together"的，不是流水线。

---

## 1. Claude Code 的架构

### 1.1 主循环

Claude Code 是闭源分发：npm 包 `@anthropic-ai/claude-code` 是编译压缩后的 JS，`anthropics/claude-code` 仓库**只放 issue 和 release，不含源码**【源码：Piebald-AI/claude-code-system-prompts 的 CLAUDE.md 明确陈述】。所以主循环是"官方行为描述 + 社区逆向"共同还原的。

官方描述的行为等价于【官方文档】：

```
1. 收到 user prompt
2. 模型决定下一步（可能调用 0..N 个工具）
3. harness 执行工具、把结果拼回消息历史
4. 回到 2，直到模型不再调用工具
5. 全程可被用户随时中断（interrupt / steer）
```

可忠实重构的伪代码（**重构，非逐行对应源码**）：

```python
def run_turn(user_input):
    history.append({"role": "user", "content": user_input})

    while True:
        # --- 上下文准备（每轮都做，见 §3）---
        ctx = assemble_context(
            system   = SYSTEM_PROMPT,          # 静态，含工具说明与环境信息
            memory   = loaded_claude_md,       # 启动时已注入，见 §3.4
            history  = history,
            attach   = attachments(),          # git status / 延迟工具增量等
        )
        ctx = maybe_compact(ctx)               # 超阈值才动作，见 §3

        # --- 采样 ---
        resp = stream(model, system=ctx.system,
                      messages=ctx.messages,
                      tools=visible_tools())    # 部分工具被延迟加载
        history.append(assistant_msg(resp))

        # --- 终止条件：不是"文本结束"，而是"没有 tool_use block" ---
        tool_calls = [b for b in resp.content if b.type == "tool_use"]
        if not tool_calls:
            return

        # --- 分批执行：只读并发，写串行（社区推断的批次策略）---
        for batch in partition(tool_calls, read_only_parallel=True):
            results = []
            for call in batch:
                decision = can_use_tool(call)   # allow / ask / deny，见 §5
                if decision is DENY:
                    results.append(tool_error(call, "denied"))
                else:
                    results.append(execute(call))  # 结果可能被截断/落盘
            history.append({"role": "user", "content": results})
```

关键点：**循环的终止条件是 `stop_reason` 的语义等价物——"这一轮没有工具调用"**，而不是解析文本。这一点所有复刻项目都一致（见 §6）。

### 1.2 工具集

官方文档把内置工具按"agency 类型"分五类【官方文档】：

| 类别 | 工具 | 为什么需要 |
|---|---|---|
| File operations | `Read` `Write` `Edit` `NotebookEdit` | 读写代码 |
| Search | `Glob` `Grep` `LSP` | 定位代码，省 token |
| Execution | `Bash` `PowerShell` | 跑测试、git、构建——万能逃生口 |
| Web | `WebFetch` `WebSearch` | 查文档、查报错 |
| Code intelligence | （插件提供） | 编辑后的类型错误 |

编排类工具：`Agent`(子 agent)、`TodoWrite`(计划)、`Skill`、`ToolSearch`、`EnterWorktree`、`AskUserQuestion`、`TaskStop`、`Monitor`、`SendMessage`。

`Task`/`Agent` 的输入 schema 极简【源码：`Yuyz0112/claude-code-reverse` 的 `results/tools/Task.tool.yaml`】——只有三个字段：

```yaml
properties:
  description:   {type: string}   # "A short (3-5 word) description"
  prompt:        {type: string}   # 完整任务
  subagent_type: {type: string}
required: [description, prompt, subagent_type]
additionalProperties: false
```

`additionalProperties: false` 值得抄：它把模型"编造参数"的错误变成**即时的 schema 失败**，而不是运行期的静默忽略。

### 1.3 工具并发：批次而非全并发

**【社区推断】** 社区逆向（QianJinGuo/wiki-public 的架构分析，原文源自一篇微信技术文）称：Claude Code 对同一轮里的多个工具调用按"读/写"分批，只读工具（Glob/Grep/Read）并发、写工具（Edit）串行，默认最大并发 10，可由 `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` 覆盖。

这一条我**无法用源码验证**，但从设计上高度可信：写操作并发会破坏"读后写"的因果序，而只读操作并发是纯粹的延迟优化。可验证的间接证据是官方文档明确鼓励模型**在一条消息里发多个工具调用**（`Agent` 工具的描述里写"Launch multiple agents concurrently whenever possible... use a single message with multiple tool uses"【源码：Task.tool.yaml】）。

**教训**：并发能力必须由模型在**单条 assistant message** 里发起，否则 harness 的并发机制等于不存在。

### 1.4 System prompt 结构

社区逆向还原的旧版 system prompt 骨架【源码：`Yuyz0112/claude-code-reverse` 的 `results/prompts/system-workflow.prompt.md`，193 行】。结构顺序很讲究：

1. **身份 + 硬约束**：`You are an interactive CLI tool that helps users with software engineering tasks.`
2. **安全边界**：只协助防御性安全任务；不得猜测 URL
3. **元信息**：如何给 Claude Code 提反馈、如何查文档（把文档 URL 清单写进 prompt）
4. **Tone and style**：极端的简洁要求——"fewer than 4 lines"、"One word answers are best"，并配 6 个 few-shot 示例（`user: 2+2` → `assistant: 4`）
5. **行为规则**：必须用 TodoWrite 做计划
6. **Code References**：引用代码时用 `file_path:line_number`，配示例
7. **尾部动态注入**：`gitStatus` 快照——"This is the git status at the start of the conversation. Note that this status is a snapshot in time, and will not update during the conversation."

第 7 点是最有信息量的设计：**Claude Code 不注入目录树，注入 git 状态**。【社区推断】的理由是"目录树是静态快照，git 状态是动态执行背景；对编程任务来说'改了哪些文件'比'目录里有什么文件'更有决策价值"，目录结构让模型用 Glob/Grep 按需探索，不占固定 token 预算。

注意第 4 点的做法：**用 few-shot 示例来锚定输出格式，而不是用形容词**。"Be concise" 是无效指令；`user: 2+2 → assistant: 4` 是有效约束。

### 1.5 扩展面：Skills / Slash commands / MCP

- **Skills** 已与 slash command 合并：`.claude/commands/deploy.md` 与 `.claude/skills/deploy/SKILL.md` 都产生 `/deploy`【官方文档】。`SKILL.md` 由 YAML frontmatter（`description` 决定何时自动触发）+ markdown 正文组成，是**渐进披露（progressive disclosure）**：平时只有 description 占 context，正文在调用时才加载。
- **动态上下文注入**：skill 正文里写 `` !`git diff HEAD` ``，harness 在模型看到内容**之前**执行命令并替换该行【官方文档】。这比"让模型自己去跑 git diff"省一轮往返。
- **MCP**：外部工具以 `mcp__<server>__<tool>` 命名空间接入，权限规则可按 server/tool 粒度配置。

### 1.6 Hooks

Hooks 是 Claude Code 里**唯一允许用户代码插入循环的扩展点**，且语义设计得很克制【官方文档：<https://code.claude.com/docs/en/hooks>】。事件面很宽（SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、PostToolUseFailure、PostToolBatch、PermissionRequest、PermissionDenied、SubagentStart、SubagentStop、PreCompact、PostCompact、Stop、StopFailure、PreModelSwitch、FileChanged、ConfigChange 等 30+ 个）。

**退出码语义（这是最值得抄的部分）**【源码：官方 hooks 文档 L787-L880】：

| 退出码 | 语义 | 效果 |
|---|---|---|
| `0` | 成功，无裁决 | 继续走正常权限流程；stdout 的 JSON 若合法则**字段生效** |
| `2` | **阻断性错误** | **阻止动作**；stderr 成为给模型的错误信息 |
| 其他 | 非阻断错误 | 动作继续，只产生一条 `hook error` 提示 |

原文两句关键陈述：

> "Exit code 0 with no output means the hook has no decision to report, so the tool call continues through the normal permission flow. **The hook can deny the call, but staying silent doesn't approve it.**"

> "Exit 2 blocks even when your hook prints JSON... Even a `permissionDecision` of `"allow"` doesn't let the action through."

这是**fail-open by default, fail-closed by explicit code** 的经典实现：静默不等于批准（安全），但也不阻断（可用性）。三值语义（无裁决 / 阻断 / 非阻断噪音）比布尔 allow/deny 表达力强得多。

还有两个细节值得注意：`asyncRewake`——后台 hook 以 exit 2 退出时**唤醒 Claude** 并把 stderr 作为 system reminder 注入；`onFailure: "block"`——让"hook 自己崩了"也算阻断，防止策略 hook 路径写错后静默失效。

### 1.7 权限模式

官方定义的六种模式【官方文档：<https://code.claude.com/docs/en/permissions>】：

| 模式 | 行为 |
|---|---|
| `default`（别名 `manual`） | 每个工具**首次**使用时询问 |
| `acceptEdits` | 自动接受工作目录内的文件编辑与 `mkdir`/`touch`/`mv`/`cp` |
| `plan` | 只读探索，不改源文件 |
| `auto` | 常规操作不询问；shell 命令与网络请求执行前由**后台 classifier** 审核 |
| `dontAsk` | 把所有"本该询问"的调用**自动拒绝**（而非放行） |
| `bypassPermissions` | 跳过所有提示（受保护路径除外） |

`dontAsk` 是最反直觉也最有用的一个：它把"无人值守"实现为**默认拒绝**，而不是默认放行。这是 headless/CI 场景的正确默认值。

---

## 2. 工具设计的具体教训

### 2.1 为什么 Edit 是字符串替换，不是 diff/patch

官方对 Edit 的定义极其明确【源码：官方 tools-reference 文档 L249-L258】：

> "The Edit tool performs exact string replacement. It takes an `old_string` and a `new_string` and replaces the first with the second. **It doesn't use regex or fuzzy matching.**"

三条硬性检查：**read-before-edit**、**match**（一个空格的差异就失败）、**uniqueness**（`old_string` 必须唯一出现，否则要么加上下文，要么 `replace_all: true`）。

工具描述本身把设计意图写出来了【源码：`Piebald-AI/claude-code-system-prompts` 的 `system-prompts/tool-description-edit-minimal-old-string-guidance.md`，ccVersion 2.1.173】：

> "Keep `old_string` minimal — usually 1-3 lines, only enough to be unique in the file. **Including excess context wastes tokens and is an error.**"

我判断这是三个因素的合成（前两条有证据，第三条是推断）：

1. **Token 效率**——diff 需要模型输出上下文行 + 行号，str-replace 只需要"锚点 + 新内容"。
2. **失败模式确定性**——没有 fuzzy matching 意味着**要么精确成功，要么明确报错**。模糊匹配会让"差不多对了"的编辑静默写坏文件，这在 agent 场景是灾难。
3. **模型可靠性**（推断）——精确字符串匹配是模型的强项（复制），统一 diff 的行号算术是弱项（计数）。让模型做它擅长的事。

**但要诚实：这不是唯一正解。** Codex 选择了 patch 路线——`codex-rs/core/src/apply_patch.rs` 和独立的 `apply-patch` crate【源码：仓库目录结构】。patch 的优点是**一次调用改多处**、天然表达"删/增/移动"，代价是格式脆弱、模型要算行号。两种方案都活着，说明**这是权衡而非真理**：小步精确编辑 → str-replace；大范围重构 → patch。

### 2.2 为什么 Bash 是一个工具而不是很多个

`learn-claude-code` 的 s01 给出了最干净的证明：**只用 bash 一个工具就能构成完整 agent loop**【源码：`s01_agent_loop/code.py`，全文 153 行 / 129 行非空】。它的整个工具定义是：

```python
TOOLS = [{
    "name": "bash",
    "description": "Run a shell command.",
    "input_schema": {"type": "object",
                     "properties": {"command": {"type": "string"}},
                     "required": ["command"]},
}]
```

但 Claude Code 同时装了 Glob/Grep/Read，并在 Bash 描述里**明确劝阻**用 bash 做这些事【源码：`tool-description-bash-prefer-dedicated-tools.md`】：

> "IMPORTANT: Avoid using this tool to run [READ_ONLY_SEARCHING_BASH_COMMANDS] commands, unless explicitly instructed or after you have verified that a dedicated tool cannot accomplish your task."

**结论**：Bash 提供的是**能力上限**（Turing-complete 的逃生口），专用工具提供的是**可靠性与 token 效率**。专用工具不是"bash 的替代品"，是"高频路径的缓存"——Glob 返回结构化路径列表，而 `find` 的输出需要模型再解析一遍。

设计顺序因此是：**先给 bash 让 agent 能干活，再按"高频 + 高 token 成本 + 高失败率"三个指标逐个替换成专用工具。**

### 2.3 工具结果的体积上限

这是 Claude Code 里数字最硬的约束【官方文档：tools-reference + writing-tools-for-agents】：

| 位置 | 限制 | 超限行为 |
|---|---|---|
| Bash（成功结果） | inline ≈ **30,000 字符** | 落盘为会话目录文件，模型收到**路径 + 前 2,000 字符预览**；文件超 64 MiB 截断 |
| Bash（失败结果） | inline ≈ **10,000 字符** | **只给头尾摘要，不给文件路径** |
| Bash 回读窗口 | `BASH_MAX_OUTPUT_LENGTH` 默认 30,000，硬上限 150,000；或 `bashOutputMaxChars` 至 128,000 | 只影响回读窗口，**不提高 inline 上限** |
| Bash 输出总量 | 超 **5 GB** 直接 kill 进程 | — |
| Read | 单次 **25,000 token**（`CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` 可调） | 返回首页 + `PARTIAL view` 提示用 `offset`/`limit` 继续 |
| Read | 整文件 > **256 KB** | 报错，要求改用 `offset`/`limit` 或 Grep |
| Glob | **100** 个文件 | 返回截断标记，提示收窄 pattern |
| 工具响应（通用） | **25,000 token** | Anthropic 原话："For Claude Code, we restrict tool responses to **25,000 tokens** by default" |

**注意"失败比成功给得更少"这一条**——它是整张表里最有设计感的地方。成功结果超限时给**文件路径**（模型可以自己再去读），失败结果超限时**只给头尾摘录、不给路径**。理由很清楚：失败日志是典型的"大量重复 + 关键信息在头尾"，把 5 万行 build error 原样灌进上下文，既烧 token 又不提升决策质量（呼应 §6 的 P8）。**给模型的失败信息应当被裁剪，而不是被转发。**

另一个细节：Bash 输出是**流式落盘**的——命令边跑边写入工作文件，跑完再回读。所以 5 GB 的 kill 阈值和回读窗口是两回事。

【社区推断】补充了一个更细的机制：每个工具声明 `maxResultSizeChars`，超限结果**自动持久化到磁盘**，模型拿到路径引用；但 `Read` 被设为 `Infinity`（不落盘）——否则会陷入"读文件 → 得到路径 → 再读"的死循环。这个推理链很有说服力：**落盘机制必须对"以读文件为职责"的工具豁免**。

### 2.4 工具命名与描述直接决定可靠性

Anthropic 官方把这当成一等公民【官方文档：writing-tools-for-agents】：

> "Tools are a new kind of software which reflects **a contract between deterministic systems and non-deterministic agents**."

同一篇给出的具体建议：命名空间化（`mcp__server__tool`）、返回有意义的上下文而非裸数据、为 token 效率优化响应、**把工具描述当作 prompt 来工程化**。最有力的一条实证是：Anthropic 建议**用 Claude Code 本身去自动优化工具描述**，对着 eval 迭代。

Claude Code 自己就吃这碗饭：`Edit` 的描述有三个版本（完整版 / 精简版 / 单次替换版），按场景切换【源码：`tool-description-edit*.md` 三个文件】。**同一工具配多套描述**，说明描述是性能参数而不是文档。

---

## 3. 上下文管理

### 3.1 压缩触发阈值——别信"92%"

网上流传的"~92% context 触发 auto-compact"**没有证据支持**。可验证的事实是【官方文档：model-config#default-auto-compact-thresholds】：

- 默认：**在模型 context limit 处**压缩（不是 92%）
- 原生 1M window 的模型（Sonnet 5+、Haiku 5.5、Opus 4.7+）：默认在 **约 967K token** 时压缩（≈96.7%）
- Sonnet 4.6 / Opus 4.6 未开 extended context：在 **200K 边界**压缩
- 可用 `/autocompact <token 数>` 手动调低窗口
- 存在 `idleCompaction`：会话闲置时也会压缩

【社区推断】给出的公式是 `context_window - 输出保留(20K) - buffer(13K)`，对 200K 模型得到 ≈167K（≈83%）。这个公式**与官方"在 limit 处压缩"矛盾**，两者可能对应不同版本或不同模型配置。**结论：阈值是动态绑定的，不要硬编码一个百分比。**

### 3.2 压缩的层级

【社区推断】描述了一个五层梯度（**未经源码验证，但层次划分本身很有参考价值**）：

| 层 | 机制 | 是否调 LLM |
|---|---|---|
| 1. 工具结果预算 | 超大结果落盘，只留引用 | 否 |
| 2. snipCompact | 规则打分删除低价值历史片段，返回 `tokensFreed` | 否 |
| 3. microCompact | 借 API 的 `cache_edits` 在**服务端**删除旧工具结果，本地消息不变 | 否 |
| 4. contextCollapse | 旧对话折叠成摘要，**保留近期原始粒度**；~90% 准备、95% 强制 | 是 |
| 5. autoCompact | fork 子 agent 生成完整摘要，替换为 `compact_boundary` + 摘要 + 保留尾部 + 重注入 attachments | 是 |

第 3 层（microCompact）是思路最巧的：**利用 prompt cache 的服务端机制做删除**，本地消息不动，所以**前缀 cache 不失效**。这解释了为什么"microcompact"在社区讨论里被反复提到——它解决的是"省 context"和"保 cache"的冲突。

官方文档确认了压缩后的恢复行为【官方文档：context-window】：

- 压缩后**重读最多 5 个最近修改过的文件**；单文件超 5,000 token 则只留路径引用
- **Skill 正文重新注入**，超大 skill 截断（保留开头——所以重要指令要写在文件前面）
- `SessionStart` hook 匹配 `compact` source 时会重新运行并把输出加入压缩后上下文
- **path-scoped rules 和嵌套 CLAUDE.md 会被摘要掉**（因为它们是以消息形式进入历史的）；要跨压缩保留就必须去掉 `paths:` frontmatter

还有一个防死循环的设计【官方文档】：如果单个文件/工具输出大到"每次摘要后立刻又填满"，Claude Code **在几次尝试后停止自动压缩并报错**，而不是无限压缩。

### 3.3 子 agent：上下文隔离

官方定义【官方文档：sub-agents】：

> "Each subagent runs in its own context window with a custom system prompt, specific tool access, and independent permissions."

三条硬事实：

1. **`Explore` 和 `Plan` 子 agent 启动时既不加载 CLAUDE.md 也不加载 git status**——为了"快而便宜"。其他子 agent 默认加载，除非设 `omitClaudeMd`。
2. **主对话的 auto memory 不加载进子 agent**；例外是 **fork**——fork 继承父对话与 system prompt。
3. 子 agent 描述总长超 **15,000 token** 时启动报警告——因为所有子 agent 的 description 都常驻主 context。

社区逆向把**为什么**说得最透【源码：`Yuyz0112/claude-code-reverse` README】：

> "This design makes Sub Agent an effective way to optimize main context space. In some independent tasks... multiple rounds of Agent tool call/result interactions generate a lot of context **irrelevant to the final required result**... Sub Agent can isolate this **'dirty context'** in the sub context, which disappears when the Sub Agent task is completed, while the main context only retains the small portion of needed results."

Task 工具描述里的对应条款【源码：Task.tool.yaml】：

> "Each agent invocation is **stateless**. You will not be able to send additional messages to the agent... your prompt should contain a highly detailed task description... and you should specify exactly what information the agent should return back to you in its **final and only message**."

**这就是"子 agent 结果是摘要"的根本原因**：不是设计偏好，而是**接口约束**——单向、单次、只回一条消息，所以返回值必须是压缩过的结论。

### 3.4 CLAUDE.md：持久上下文

【官方文档：memory】加载规则比想象中细：

- 加载**工作目录及其所有上级目录**的 `CLAUDE.md` / `CLAUDE.local.md`
- **全部拼接，不覆盖**；顺序从文件系统根到工作目录，所以**离你最近的规则最后读到**（"最后读到"= 优先级最高）
- 同目录内 `CLAUDE.local.md` 追加在 `CLAUDE.md` 之后
- **子目录的 CLAUDE.md 按需加载**：当 Claude 读/写/编辑该子目录里的文件时才加载
- `@path/to/import` 支持递归导入，**最大深度 4 跳**
- 块级 HTML 注释 `<!-- ... -->` 在注入前被**剥离**（人类维护者备注不花 token）
- 单文件 > 4 MiB 则整个跳过
- **auto memory** 的 `MEMORY.md` 索引只加载**前 200 行或 25 KB**，超出的部分在下次加载时丢弃；写超限会报错要求重写索引

两个设计洞察：

1. **拼接而非覆盖** = 让"更具体的规则"天然获胜，不需要显式的优先级语法。
2. **按需加载子目录 CLAUDE.md** = 用"文件访问"作为加载触发器，把 memory 变成**惰性的、路径绑定的**，而不是启动时全量塞入。

官方还明确了一句边界【官方文档】：

> "Claude treats them as **context, not enforced configuration**. To block an action regardless of what Claude decides, use a PreToolUse hook."

### 3.5 KV-cache / prompt 稳定性

这是 harness 里最容易被忽略、但成本最高的约束。**前缀一旦变化，整段 prefix cache 失效，成本和延迟都翻倍。**

【社区推断】记录了一个真实的演进过程（很有教学价值）：

- **早期方案**：把"当前已发现的延迟加载工具列表"拼成 `<available-deferred-tools>` 块插到第一条用户消息前面 → **工具池每变一次，cache 全废一次**
- **现在的方案**：`deferred_tools_delta`——工具发现信息走**独立 attachment**，不改消息流。system prompt 和消息历史保持稳定，attachment 作为增量附加在固定位置，**前缀始终不变**

**可迁移的原则**：任何"会变化的状态"都不能插进消息流的前部。要么放尾部，要么走独立通道（attachment / 单独的 user message / 工具结果）。这条原则直接决定了：memory 注入、工具发现、todo 状态、git 状态——**全部应放在历史尾部或侧通道，绝不放 system prompt 开头**。

---

## 4. 权限与安全

### 4.1 分层模型

```
用户显式意图
    ↓
permission mode（default / acceptEdits / plan / auto / dontAsk / bypass）
    ↓
allow / deny / ask 规则（Tool 或 Tool(specifier)）
    ↓
PreToolUse hooks（exit 2 可硬阻断）
    ↓
canUseTool 回调 / classifier（auto 模式）
    ↓
工具自身的 checkPermissions()
    ↓
执行
```

### 4.2 真正可执行的边界

官方最诚实的一句话【官方文档】：

> "**Permission rules are enforced by Claude Code, not by the model.** Instructions in your prompt or `CLAUDE.md` shape what Claude tries to do, but they don't change what Claude Code allows."

这句话定义了安全模型的边界：**prompt 里的规则是"建议"，只有 harness 里的规则是"约束"**。任何"在 CLAUDE.md 里写'不要删数据库'"的做法都是无效安全措施。

规则语法 `Tool` 或 `Tool(specifier)`，例：`Bash(npm run build)`、`Read(./.env)`、`WebFetch(domain:example.com)`、`Agent(isolation:worktree)`。

**这里有一个极有价值的安全细节**——参数匹配**故意不允许匹配工具的主内容字段**【官方文档】：

> "You can't match a tool's primary content field this way: `command` for Bash... A rule like `Bash(command:rm *)` would be **bypassable by a compound command**, so Claude Code ignores it and emits a startup warning. Use `Bash(rm *)` instead."

即：**在命令字符串层面做前缀匹配是不可靠的**，因为 `cd /tmp && rm -rf x` 会绕过 `Bash(command:rm *)`。正确做法是用 shell 感知的 specifier。这条对所有自己写权限系统的项目都成立：**别对自由文本做子串匹配当安全边界**。

`deny` 规则还有一个强语义：作为 deny 时 `Bash(*)` 与 `Bash` **会把工具从模型 context 里移除**——不只是拒绝调用，而是让模型根本看不见。

### 4.3 沙箱：真正可强制的那一层

Codex 的沙箱是三平台原生实现，这是开源项目里最认真的一套【源码：`codex-rs/sandboxing/src/lib.rs` 的模块列表 + `codex-rs/linux-sandbox/README.md`】：

| 平台 | 机制 |
|---|---|
| Linux | **bubblewrap** 做文件系统与 namespace 隔离 + **seccomp** 做 syscall 过滤 + `PR_SET_NO_NEW_PRIVS`；保留 legacy **Landlock** 实现；Linux PID namespace |
| macOS | **seatbelt**（`sandbox_init` 策略） |
| Windows | `windows-sandbox-rs`：**AppContainer** + **restricted token** + **WFP（Windows Filtering Platform）防火墙过滤**；另有 MXC 沙箱后端 |

Windows 实现里的原话很有信息量【源码：`windows-sandbox-rs/src/lib.rs`】：

> "WRITE_RESTRICTED tokens consult restricting SIDs only for writes"
> "Restricted read-only access requires the elevated Windows sandbox backend"

即：**Windows 上"只读受限"比"写受限"难做**——restricted token 的 restricting SID 默认只约束写。这是跨平台沙箱的真实成本，值得所有打算"顺手支持 Windows"的人提前知道。

**权限 vs 沙箱的本质区别**：
- **权限**是 harness 对**模型请求**的裁决（可能被 prompt injection 骗过——模型被骗着去请求，harness 只是照着裁决）
- **沙箱**是 OS 对**进程**的约束（模型被骗了也逃不出去）

所以 Claude Code 的 `bypassPermissions` 模式官方警告说"只在容器/VM 里用"——**因为一旦放弃权限层，唯一的边界就是 OS 层，而 OS 层需要你事先建立**。

---

## 5. 开源复刻项目对比

star 数与语言体积均为 GitHub API 实时查询（2026-11-06）。注意三个仓库已改名，旧 URL 会 301：
`sst/opencode` → **`anomalyco/opencode`**；`block/goose` → **`aaif-goose/goose`**；`All-Hands-AI/OpenHands` → **`OpenHands/OpenHands`**。

| 项目 | 语言 | Stars | 代码体积（KB） | 它证明了什么 | 该偷什么 |
|---|---|---|---|---|---|
| [shareAI-lab/learn-claude-code](https://github.com/shareAI-lab/learn-claude-code) | Python | **79,986** | 923（总 1,315） | **教学最优解**：s01→s17 每章一个可跑的单文件，s01 全文 153 行（129 行非空）就完成完整 loop；s15 集成版 3,330 行覆盖全部机制 | 章节化的构建顺序；s08 的上下文分层图；s06 的"子 agent 无 task 工具"防递归 |
| [anomalyco/opencode](https://github.com/anomalyco/opencode) | TypeScript | **224,977** | 50,642（总 60,635） | **client/server 分离**是可行的产品级架构（`packages/` 下有 server/client/sdk/protocol/tui/desktop/plugin） | 协议层独立成 package；TUI 与 core 解耦；Effect 风格的显式错误类型 |
| [openai/codex](https://github.com/openai/codex) | Rust | **133,458** | 81,815（总 84,084） | **沙箱可以做到 OS 级强制**（bwrap/seatbelt/WFP 三平台）；patch 路线的 `apply_patch` 可行 | 三平台沙箱分层；`run_turns` 的"pending input 重入"循环（`tasks/regular.rs`，175 行）；`COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000` |
| [charmbracelet/crush](https://github.com/charmbracelet/crush) | Go | **28,980** | 6,069 | **死循环检测可以做得极简且有效**：SHA-256 签名 + 滑动窗口 | `loop_detection.go`（81 行）：window=10、maxRepeats=5、对 (toolName, input, output) 做 SHA-256；`coordinator.go` 的会话互斥 |
| [Yuyz0112/claude-code-reverse](https://github.com/Yuyz0112/claude-code-reverse) | JavaScript | **2,444** | 25,555 | **逆向的正确姿势是抓 API 流量，不是还原源码**：monkey-patch `beta.messages.create` 记录请求/响应 | "只学它和 LLM API 交互的内容"这一方法论；`results/prompts/` 与 `results/tools/` 的语料 |
| [Piebald-AI/claude-code-system-prompts](https://github.com/Piebald-AI/claude-code-system-prompts) | JavaScript | **13,096** | 28 | **prompt 是可以被持续抽取、版本化、diff 的**（每个文件带 `ccVersion` frontmatter） | 27 个内置工具描述原文；把 prompt 变更当 changelog 管理 |
| [humanlayer/12-factor-agents](https://github.com/humanlayer/12-factor-agents) | TypeScript | **27,007** | 431 | 方法论本身有市场；12 条因子是可执行的检查表 | Factor 3/8/9/12（见 §6） |
| [charmbracelet/fantasy](https://github.com/charmbracelet/fantasy) | Go | **1,054** | 1,544 | **loop 可以被抽成库**：crush 把模型循环委托给它（`fantasy.NewAgent` + `agent.Stream`） | `PrepareStep` 钩子——每步调用前可改 messages/tools |

邻近参照（同属"编程 agent"但架构路线不同）：[cline/cline](https://github.com/cline/cline) 71,396 / [aaif-goose/goose](https://github.com/aaif-goose/goose) 56,297（Rust 重写后）/ [OpenHands/OpenHands](https://github.com/OpenHands/OpenHands) 92,809 / [Aider-AI/aider](https://github.com/Aider-AI/aider) 49,981。

**LOC 说明**：GitHub 只给语言字节数，不给 LOC。上表 KB 是**已验证的实测值**。行数按我实测的行数密度换算（8 个样本：Python 26.6–32.4 行/KB、Go 26.8–37.9、Rust 27.8–28.5、TS 25.8，均值 ≈29）：

- learn-claude-code：Python 923 KB → **≈2.7 万行**
- crush：Go 6,069 KB → **≈17 万行**
- opencode：TS 50,642 KB → **≈130 万行**
- codex：Rust 81,815 KB → **≈230 万行**

注意这含测试与生成代码，不是"核心逻辑行数"。**这些是估算，只用来说明量级差距，不要引用为精确值。** 量级结论才是重点：**教学级复刻 ≈ 2–3 万行，产品级 agent ≈ 130–230 万行，差距 50–80 倍。**

---

## 6. harness 设计的第一性原理

以下每条都附来源，且尽量给可执行的判据。

### P1. Agent = 模型 + harness；agency 在模型里，不在你的代码里

来源：<https://github.com/shareAI-lab/learn-claude-code>（README-zh 开篇），以及 Anthropic 官方"harness"定义。

判据：**如果你在写 if-else 分支来决定模型下一步做什么，你在写 workflow，不是 agent。** Anthropic 明确区分二者【官方文档：building-effective-agents】："Workflows are systems where LLMs and tools are orchestrated through predefined code paths. Agents are systems where LLMs dynamically direct their own processes."

### P2. 用最少的抽象，直接调 API

Anthropic 原话【官方文档：building-effective-agents】：

> "we suggest that developers **start by using LLM APIs directly**: many patterns can be implemented in a few lines of code. If you do use a framework, ensure you understand the underlying code. **Incorrect assumptions about what's under the hood are a common source of customer error.**"

判据：你的 loop 应该能在一个屏幕上读完。`learn-claude-code` s01 用 153 行（含注释与文档字符串）证明了这点。

### P3. Context 是有限资源，且会"腐烂"

Anthropic 引用了 **context rot** 研究：token 数增加，模型对上下文的**准确召回能力下降**【官方文档：effective-context-engineering】。所以目标不是"塞更多"，而是"塞更少但更准"。

对应设计：**just-in-time 检索**优于预先注入。Claude Code 不注入目录树（让模型 Glob 探索）、子目录 CLAUDE.md 按需加载、skill 正文调用时才加载——同一个原则的三次应用。

### P4. 工具是与"非确定性系统"的契约

Anthropic 原话【官方文档：writing-tools-for-agents】：传统 API 是"确定性系统之间的契约"，工具是"**deterministic systems 与 non-deterministic agents 之间的契约**"。所以：错误信息要写给模型看（不是写给日志看）、返回值要自带上下文、描述要像 prompt 一样迭代。

### P5. 前缀稳定 > 一切微优化

理由见 §3.5。判据：**任何逐轮变化的内容，都不允许出现在 system prompt 或历史前部。**

### P6. 隔离"脏上下文"是子 agent 的唯一刚需

不是"并行加速"，而是**上下文卫生**（§3.3 的 dirty context 论证）。判据：如果子任务的中间过程对最终答案无价值，它就该在独立 context 里发生。

### P7. 权限必须由 harness 强制，且静默 ≠ 批准

来源：官方 "Permission rules are enforced by Claude Code, not by the model" + hooks 的三值退出码。

判据：**任何"模型承诺不做某事"的设计都不是安全机制。**

### P8. 错误要压缩进上下文，而不是原样倾倒

来源：12-factor-agents 的 [Factor 9: Compact Errors into Context Window](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-09-compact-errors.md)。

判据：一段 500 行的 build log 对模型的价值 ≈ 最后 20 行 + 错误摘要。

### P9. 循环要能被外部观察、暂停、恢复

来源：12-factor-agents 的 [Factor 6](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-06-launch-pause-resume.md)、[Factor 12: stateless reducer](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-12-stateless-reducer.md)。

判据：`state = f(state, event)`。如果你不能从持久化的事件日志重放出当前状态，你就无法调试长会话。

### P10. 必须有死循环兜底

`crush` 的实现给出了最小可行方案【源码：`internal/agent/loop_detection.go`】：

```go
const (
    loopDetectionWindowSize = 10
    loopDetectionMaxRepeats = 5
)
// 对 (toolName, input, output) 三元组做 SHA-256 签名，
// 最近 10 步内同一签名出现 > 5 次 → 判定卡死
```

而【社区推断】称 **Claude Code 本身没有内置死循环检测**，兜底只有 autoCompact + 用户 ESC。如果这条属实，那它是 Claude Code 少见的明确缺口——**你的 harness 应该抄 crush，不要抄 Claude Code 这里**。

---

## 7. 对从 0 构建者的建议

### 7.1 一定要抄的（按实施顺序）

1. **先写 100 行的 bash-only loop。** 照 `learn-claude-code` s01：`while` + `messages.create` + 无 tool_use 则 break + 结果回灌。**不要在这一步加抽象。**
2. **加权限闸门，且分三态**（allow / ask / deny），不要布尔。同时**把规则匹配做在结构化参数上，不要做在自由文本子串上**（§4.2 的 compound command 教训）。
3. **给工具结果设硬上限 + 落盘。** 起步值可以直接用 Anthropic 的公开数字：通用 25,000 token、Bash inline ~30,000 字符、Read 25,000 token、Glob 100 条。
4. **加子 agent，接口做成单向单次**（输入 prompt → 输出一条摘要），并**从子 agent 的工具集里移除"创建子 agent"的工具**（`learn-claude-code` s06 的做法，防递归爆炸）。
5. **加压缩，但要分层。** 先做不调 LLM 的两层（结果落盘 + 规则裁剪），再上 LLM 摘要。**压缩后要能重注入**：CLAUDE.md、skill 正文、最近修改的文件。
6. **加死循环检测**（crush 的 10/5 窗口），成本 81 行。
7. **把"会变化的状态"全部放到历史尾部或侧通道**，保住前缀 cache（§3.5）。

### 7.2 可以忽略的

- **多平台沙箱**。Codex 的三平台实现是数万行量级的工作。从 0 构建时，先用**容器**（Docker/VM）作为边界就够——这恰好也是 Claude Code 对 `bypassPermissions` 的官方建议。
- **classifier 式 auto 模式**（Claude Code 的 `auto`）。它需要一个额外的模型调用做裁决，成本和复杂度都高，收益要等你有真实用户后才显现。
- **30+ 个 hook 事件**。先做 3 个：`PreToolUse`、`PostToolUse`、`UserPromptSubmit`。这三个覆盖 90% 的策略需求，且退出码语义（0/2/其他）可以原样照抄。
- **`ToolSearch` / 延迟工具加载**。这是为了"工具多到塞不进 context"的场景（主要是大量 MCP server）。工具少于 ~20 个时，全量注入更简单也更快。
- **microCompact 的 `cache_edits` 服务端删除**。它依赖特定 API 能力，且【社区推断】未经证实。先做本地裁剪。

### 7.3 属于过度设计的

- **自研 agent 编排 DSL / 节点图**。`learn-claude-code` README 对此的批评很直接：把 LLM 调用用 if-else 和节点图串起来不叫 agent。Anthropic 的立场一致：先用 API，别用框架。
- **为"未来可能有 100 个工具"提前设计工具命名空间与检索**。工具面是长出来的，不是设计出来的。
- **一次到位实现五层压缩**。按 §3.2 的梯度，**前两层（落盘 + 裁剪）能解决大部分问题**，且零 LLM 成本。等真的撞墙再加。
- **把 system prompt 写得很长**。看 §1.4 还原的 prompt：真正起作用的是**结构 + few-shot 示例**，不是形容词堆砌。"Be concise" 无效，`user: 2+2 → assistant: 4` 有效。

### 7.4 一句话

**Claude Code 值得学的是它的"约束"，不是它的"功能"。** 25,000 token 的截断、`old_string` 必须唯一、静默不等于批准、前缀必须稳定——这些是它在 200K 上下文里让模型不崩的真正原因。功能面（skills/hooks/MCP/子 agent）都是在这个约束框架上长出来的。

---

## 附：核心引用

**官方文档**
- Agentic loop / harness 定义：<https://code.claude.com/docs/en/how-claude-code-works>
- 工具参考（Edit 行为、截断上限）：<https://code.claude.com/docs/en/tools-reference>
- 权限（模式、规则语法、compound command 教训）：<https://code.claude.com/docs/en/permissions>
- Hooks（退出码语义）：<https://code.claude.com/docs/en/hooks>
- 记忆（CLAUDE.md 加载顺序、import 深度、MEMORY.md 限制）：<https://code.claude.com/docs/en/memory>
- 上下文窗口与压缩后恢复：<https://code.claude.com/docs/en/context-window>
- 自动压缩阈值：<https://code.claude.com/docs/en/model-config#default-auto-compact-thresholds>
- 子 agent（context 隔离、fork、15K 描述上限）：<https://code.claude.com/docs/en/sub-agents>
- Skills（渐进披露、动态上下文注入）：<https://code.claude.com/docs/en/skills>

**Anthropic 工程博客**
- Building effective agents（workflow vs agent、先用 API）：<https://www.anthropic.com/engineering/building-effective-agents>
- Effective context engineering（context rot、JIT 检索）：<https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents>
- Writing effective tools for agents（工具是契约、25K 上限）：<https://www.anthropic.com/engineering/writing-tools-for-agents>

**开源项目**
- learn-claude-code：<https://github.com/shareAI-lab/learn-claude-code>
- claude-code-reverse（v1 静态还原 + v2 流量抓取）：<https://github.com/Yuyz0112/claude-code-reverse>
- claude-code-system-prompts（27 个工具描述原文）：<https://github.com/Piebald-AI/claude-code-system-prompts>
- openai/codex：<https://github.com/openai/codex>（沙箱：`codex-rs/sandboxing/src/lib.rs`、`codex-rs/linux-sandbox/README.md`）
- anomalyco/opencode（原 sst/opencode）：<https://github.com/anomalyco/opencode>
- charmbracelet/crush：<https://github.com/charmbracelet/crush>（死循环检测：`internal/agent/loop_detection.go`）
- charmbracelet/fantasy（crush 的 loop 库）：<https://github.com/charmbracelet/fantasy>
- 12-factor-agents：<https://github.com/humanlayer/12-factor-agents>

**社区逆向（推断来源，非官方）**
- Claude Code 架构深度解析（并发批次、延迟工具、五层压缩、167K 阈值）：<https://github.com/QianJinGuo/wiki-public/blob/main/entities/claude-code-deep-architecture-analysis.md>
