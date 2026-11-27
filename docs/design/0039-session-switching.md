# ADR 0039: 交互式历史会话管理与热切换 (Interactive Session Management & Hot Switching)

- **日期**：2026-11-24
- **状态**：已采纳 / 已实施

## 背景

Witness 采用基于 Event Sourcing（事件溯源）的架构设计，所有交互事件（包括用户的 Prompt、模型的思考链与文本输出、工具调用的入参与返回值、检查点快照等）均追加写入到 `.harness/sessions/<session-id>.jsonl` 中。

在之前的版本中：
1. **只能冷启动恢复**：用户若要继续之前的会话，必须在启动进程时显式传入 `--resume <session-id>`。
2. **交互内缺乏多任务漫游能力**：在交互式终端（TUI）内，用户仅能使用 `/new` 开启空白新会话，无法在不退出进程的情况下查阅过往会话列表，也无法随时在多个任务/分支对话之间自由跳转与接力。

随着工程会话数量增多，开发者迫切需要在 REPL 内部随时查看历史任务清单并一键切换。

---

## 决策与设计方案

### 1. 会话摘要轻量扫描 (`Session.listDetailed`)
在 `src/core/session.ts` 中实现 `Session.listDetailed(cfg)`：
- 遍历 `cfg.sessionsDir` 下的所有 `.jsonl` 文件。
- 轻量提取首行 `thread/meta` 中的 `sessionId`、`createdAt`、`model`、`provider`，并提取首条 `turn/user` 的 prompt 作为会话摘要标题（Title / First Prompt）。
- 统计 `turnCount`（有效轮次总数），并提取 `updatedAt`（最后修改时间戳）。
- 结果按 `updatedAt ?? createdAt` 降序排列，保证最近活跃的会话始终排在最前面。

```ts
export interface SessionSummary {
  id: string;
  file: string;
  createdAt: number;
  updatedAt?: number;
  model: string;
  provider?: string;
  title?: string;
  firstPrompt?: string;
  turnCount: number;
}
```

### 2. 多维度友好解析定位 (`Session.resolve`)
在 `Session.resolve(cfg, query, sessions?)` 中支持三种索引模式：
1. **1-based 序号解析**：如 `/session 1`、`/session 2`，直接映射到 `sessions[idx - 1]`，免去用户手动复制长 UUID 的繁琐操作。
2. **UUID 完整匹配**：支持标准 36 字符完整 UUID。
3. **前缀模糊匹配**：如 `/session a1b2c3`，自动匹配唯一以该前缀开头的会话；若命中多个则友好报错提示前缀歧义。

### 3. 瑞士极简风格会话列表展示 (`printSessionList`)
在 `src/cli.ts` 中提供统一的列表呈现，遵循无多余边框、紧凑对齐的瑞士风格：
- 显示最近 10 个会话。
- 当前活跃会话使用绿色星号 `*` 及 `[当前]` 标签显著标识。
- 序号高亮：`[1]`、`[2]`...
- 短 ID 与相对时间：显示如 `2m`、`3h`、`5d`。
- 模型名与轮次：如 `deepseek-chat` · `12 轮`。
- 任务摘要截断预览：一目了然看清当时在处理什么任务。

### 4. 交互式热切换与上下文安全隔离
在交互式 Readline 主循环中接入 `/sessions`、`/session <序号|ID>` 及 `/resume <序号|ID>`：
1. **当前会话防护**：若用户指定切换到当前已处于的会话，友好提示并返回，不做无效重载。
2. **状态重置与安全边界**：
   - 切换活动会话：`session = Session.resume(cfg, target.id); state.session = session;`
   - **清空会话级权限许可**：`state.sessionApprovals.clear()`，防止跨会话继承上一会话敏感操作（如 git push、写文件）的免审授权。
   - **重置失败重试记录**：`state.lastFailure = null`，避免 `/retry` 误重放旧会话遗留的失败指令。
   - **状态栏与 Token 重新计量**：通过 `ContextManager(cfg).estimateTokens(resumed)` 精准重估历史上下文 Token，并清空当前待提交的 `userPrompt`、`answer`、`tools` 视图缓存。
