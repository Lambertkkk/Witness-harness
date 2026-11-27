# ADR 0033：闭环验证回路（Verification Loop：增量诊断与退出门禁）

> 状态：**已确认并实现**（2026-11-23）
> 解决：改完代码即时发现语法/类型错误（Post-Edit），并在结束任务前自动执行测试门禁（Stop Hook），避免“留下隐性 Bug、改完就溜”。

## 背景与痛点

很多 Agent harness 改完代码后只要工具没有抛出 I/O 异常就算成功；模型在输出一句“修改完成”后便退出，经常把类型报错、语法疏漏或单元测试失败留给用户手动发现。

如果一刀切地在每个 `edit_file` / `write_file` 后同步跑全量测试，中大型项目会引入 3~10 秒的严重延迟，严重破坏极简和流畅的交互体验。

## 设计与决策

| # | 决策 | 选定 |
|---|---|---|
| D101 | 触发时机 | **批次末尾增量诊断 (Batch-Tail)**：同一批并行/串行文件改完后只跑 1 次，结果附在最后一个写工具末尾 |
| D102 | 退出门禁 | **Stop Hook (Verification Gate)**：在 `!toolCalls.length` 即将结束前拦截，改动过代码才跑验证命令 |
| D103 | 熔断机制 | 验证失败最多自动打回重修 **2 次**（`maxVerifyRetries` 可配），超过上限后带错误交差，杜绝无限死循环 |
| D104 | 输出降噪 | 复用头尾截断（前 30 行 + 后 30 行），避免几千行构建日志撑爆 Context Window |
| D105 | 配置发现 | 优先从项目根目录 `AGENTS.md` / `HARNESS.md` / `WITNESS.md` 的 YAML frontmatter 或 HTML 注释读取 |

## 实现

1. `src/core/verification.ts`：
   - `runVerificationCommand`: 安全子进程执行器，通过 `cleanChildEnv` 防止 API key 泄露给测试代码。
   - `formatDiagnosticOutput`: 头尾截断格式化器。
   - `extractWorkspaceVerification`: 提取 `verify_command` 和 `post_edit_command`。
2. `src/core/loop.ts`：
   - 追踪每轮修改文件：`this.modifiedFiles`。
   - `executeBatch` 结束时运行 Batch-Tail 增量诊断，若失败追加 `⚠️ [Post-Edit 增量诊断警告]`。
   - `runTurn` 即将以纯文本收尾时触发 `runVerificationCommand`，失败则自动回灌带有失败日志的 `item/user` 消息并 `continue` 步进让模型即时修复。
3. `src/tools/subagent.ts`：
   - 放开 `explore` 的 `parallel: true`，结合 `BatchGrouping` 原生支持并发调研。

## 验证

- `test/verification.test.ts`（7 条通过）：包含端到端 mock SSE 自动化拦截打回并成功修复的全闭环测试。
