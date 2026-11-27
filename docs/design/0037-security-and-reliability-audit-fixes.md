# ADR 0037: 安全边界与可靠性加固 (Security & Reliability Hardening)

- **日期**：2026-11-24
- **状态**：已采纳 / 已实施

## 背景

在对 `witness-harness` 架构进行源码级安全审查时，发现了 3 个高危/正确性缺陷与 2 个中危边缘用例缺陷：

1. **`explore` 子 Agent 安全边界失效（严重安全漏洞）**：`AgentLoop` 构造函数原本无条件注入全量 `buildTools(cfg)`，`extraTools` 仅为追加。`runExploreSubagent` 虽传入 `buildExploreTools(cfg)`，但由于未覆盖 `write_file`、`edit_file`、`run_script`，且子 Agent 采用自动同意审批策略（`askApproval: () => accept`），子 Agent 在物理上能够执行任意写文件与脚本执行，违反了 ADR 0015 的只读承诺。
2. **MCP 子进程凭据泄露（严重安全漏洞）**：`src/core/mcp.ts` 在 `connectServer` 生成子进程时直接采用 `env: { ...process.env, ...server.env }`，绕过了 ADR 0012 的 `cleanChildEnv` 机制，导致宿主环境变量中的 `DEEPSEEK_API_KEY`、`LONGCAT_API_KEY`、GitHub/AWS Token 等高危敏感凭据全部裸露给第三方 MCP 服务进程。
3. **流式重试中间态重发导致内容翻倍（严重可靠性缺陷）**：`DeepSeekAdapter.stream()` 使用 `yield* this.streamOnce` 配合外层重试循环。若连接在已产出部分 token/thinking 块后断开（如长任务中途出现 `ECONNRESET`），外层重试会从 token 0 重新向模型发起请求，导致终端和会话日志中输出重复、甚至工具调用出现重复或错乱。
4. **`globToRegex` 吞掉字符集（中危缺陷）**：`src/tools/filesystem.ts` 的 `globToRegex` 在转义未识别字符时无条件对 `[` 和 `]` 增加反斜杠转义，导致 `file[0-9].ts` 或 `src/[ab].js` 无法匹配。
5. **`run_script` 参数引号切割与 Windows 中文输出转码（中危缺陷）**：`src/tools/runscript.ts` 的 `args` 原本通过简单的 `split(/\s+/)` 拆分，破坏了带空格的引号参数（如 `--msg "hello world"`）；且在 Windows 上输出采用 `utf8` 硬解码，未复用 `bash.ts` 的 GBK 降级逻辑。

---

## 决策与设计方案

### 1. 物理级子 Agent 工具隔离 (`opts.tools`)
- 在 `AgentLoop` 构造函数配置项中增加 `tools?: ToolDef[]`。
- 当传入 `opts.tools` 时，`this.tools = [...opts.tools, ...extraTools]`，**完全跳过默认全量 `buildTools(cfg)` 与 `buildExploreSubagentTool` 的注入**。
- `runExploreSubagent` 显式传入 `{ allowSubagent: false, tools: buildExploreTools(cfg) }`。
- 测试回归：断言 `loop.tools` 仅包含只读工具，绝无 `write_file`、`edit_file`、`run_script`、`todo_write`。

### 2. MCP 进程环境脱敏 (`cleanChildEnv`)
- `src/core/mcp.ts` 引入 `cleanChildEnv`。
- 启动 MCP 服务进程时改用 `env: cleanChildEnv(server.env)`，确保在保留系统必要 PATH、Node 等基础环境的同时，黑名单抹去所有以 `API_KEY`、`TOKEN`、`SECRET` 结尾的环境变量与匹配模式的高危值，同时允许服务器配置自身的 `server.env` 覆盖注入所需配置。
- 测试回归：通过真实启动 Node 探针进程验证子进程读取到的敏感 API Key 为空。

### 3. 流式重试的 Fail-Closed 防重机制 (`yieldedAny`)
- 在 `DeepSeekAdapter.stream()` 中追踪 `let yieldedAny = false`。
- 通过显式消费生成器 `const next = await gen.next()`：
  - 若 `streamOnce` 在产出首个 chunk 之前发生网络或重试错误（如初始握手 429/502/ECONNRESET），`yieldedAny === false`，安全执行指数退避重试；
  - 若已有至少 1 个 chunk 被下游 `yield`（`yieldedAny === true`），发生异常时直接 re-throw，绝不重头重放，避免输出翻倍和状态漂移。
- 测试回归：分别模拟首字节前故障（触发重试）与首字节后网络中断（立即抛出中断）。

### 4. `globToRegex` 状态机支持字符集
- 解析模式串时维护 `inClass` 状态，识别 `[...]` 结构。
- 正确映射 `[!...]` 与 `[^...]` 为正则取反字符集 `[^...]`，保留字符范围（如 `[0-9]`、`[a-z]`）。对于未闭合的左方括号安全降级为普通字面量 `\\[`。
- 测试回归：覆盖普通字符集、取反字符集及非闭合异常情况。

### 5. `parseCliArgs` 与 Windows 输出双重保障
- 在 `src/tools/runscript.ts` 中实现完整的命令解析器 `parseCliArgs`，准确识别单引号、双引号及反斜杠转义，保证传给 Node/Python 脚本的 CLI 参数完整对齐。
- 子进程环境注入 `cleanChildEnv({ PYTHONIOENCODING: "utf-8" })`。
- 收集子进程输出的原始字节块，在进程结束时通过 `decodeWindowsOutput` 集中解码：优先识别有效 UTF-8，若发现乱码标志 `\uFFFD` 则降级至 CP936 (GBK) 解码，彻底解决 Windows 中文输出乱码。
