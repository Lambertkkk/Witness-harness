# ADR 0013：`/undo` — 对话与工作区一致性回滚

> 状态：**已确认并实现**（2026-11-14 与用户讨论）
> 触发：技术合伙人评审指出「Event Sourcing 只记录了 Agent 的思考与调用，
> **没有记录外部世界（文件系统）的快照**」——若只回滚对话到第 8 轮，磁盘上的
> 代码已被第 9~14 轮改得面目全非，模型上下文与真实工作区彻底失步。
> 原则：影响使用效果的决策先问用户。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D40 | 回滚机制 | **影子 Git 仓库**：harness 自建 `.harness/shadow.git`，不碰用户项目 git |
| D41 | 回滚粒度 | **撤到上一个 turn**（一次 `/undo` 回退一轮用户交互，可连按多次） |
| D42 | 未跟踪文件 | **全量纳入基线快照**：首次启用时把工作区现有文件全部做基线，回滚不丢用户原有文件 |

## 现状与关键约束（动手前查清的事实）

- 每个 turn 有 `turn/start` / `turn/end`，`turnId` 是 UUID → **天然的回滚锚点**。
- 事件流是 append-only，**绝不物理截断** `.jsonl`。
- 默认工作区**不是 git 仓库**，但里面有用户真实项目与 `node_modules`。

### 探针实测踩到的坑（决定了实现方案）

| 方案 | 结果 |
|---|---|
| `git write-tree` + `read-tree` + `checkout-index -a -f` | ❌ 能还原已跟踪文件内容，但**不会删除检查点之后新增的文件**（`b.txt` 残留）→ 状态撕裂 |
| **`git commit-tree` + `reset --hard <commit>`**（选定） | ✅ 内容还原、新增文件自动删除、工作区**不产生 `.git`** |

所以不选「只记 tree hash」的朴素做法，而是每个检查点生成**真正的 commit**，让 git 自己处理全部一致性。

## 实现约束

### 影子仓库（`src/core/checkpoint.ts`）

- `GIT_DIR=<workspace>/.harness/shadow.git`（bare）、`GIT_WORK_TREE=<workspace>`：
  独立隔离，**不碰用户真实 `.git`**，也不在工作区里创建 `.git`。
- 忽略目录：`node_modules` / `.git` / `.harness` / `dist` / `build` / `coverage` /
  `.next` / `.turbo` / `target` / `__pycache__` / `.venv` 等，避免快照爆炸。
- `listWorkspaceFiles()` 精确挑选文件，用 `--pathspec-from-file=- --pathspec-file-nul`
  传给 `git add`，规避超长命令行。
- `git unavailable` 时**优雅降级**：`snapshot()` 返回 null，事件不带 commit，
  `/undo` 明确报错而不是崩溃。
- 写 `.harness/SHADOW-README.txt` 说明该仓库由 harness 管理、可安全删除。

### 检查点写入

`AgentLoop.run()` 在每个 `turn/start` **之前**调用 `shadow.snapshot()`，把 commit hash
记进 `turn/start.workspaceCommit`。真实运行探针确认：每个 turn/start 都带该字段。

### 回滚（`/undo`）

`undoLastTurn(session, repo)` 做两件**必须同时成功**的事：

1. **对话**：追加 `thread/rollback` 事件（`atSeq` / `toTurnId` / `workspaceCommit`）。
   `deriveMessages()` 取最后一个 rollback 作为 cutoff，隐藏其后所有事件；
   日志本身保持 append-only，可审计。**不插入 `[此前对话的摘要]` 占位符**
   （那是压缩用的，回滚不该产生假摘要）。
2. **磁盘**：`shadow.restore(commit)` → `read-tree --reset -u` + `reset --hard`。

**顺序刻意是先还原磁盘、再改对话**：若磁盘还原失败，对话保持不动，
两者维持原状的一致性，绝不制造新的失步（fail closed）。

连按 `/undo` 会沿可见检查点继续往回走；没有更多检查点时返回 `no-checkpoint`。

### 不改变

- 事件日志 schema 只**新增**字段/类型，不删改既有类型；`--json` / `--print` 输出不变。
- 压缩（`surface/replace`）、插话、PTC、路径锁、记忆、环境安全全部保留。
- 用户真实 git 仓库、`.gitignore`、工作区现有文件全部不动。

## 测试与实测

- 单元：内容还原 + 删除新增文件 + 排除目录不动 + 无 `.git` 产生。
- 回归：**对话与磁盘一起回滚**（消掉 turn-2 消息的同时文件回到 turn-2 前状态）；
  日志仍保留全部事件并新增 rollback 标记。
- 单元：连续 `/undo` 逐级回退，最终无检查点时 fail closed。
- 交互：`/undo` 在无检查点会话里明确提示而非崩溃。
- **真实 CLI 端到端**：mock 模型调用 `write_file` 把 `target.txt` 改成
  `CHANGED-BY-AGENT` → `/undo` → 磁盘精确还原为 `ORIGINAL`，TUI 输出
  `↩ 已撤销上一轮：对话回到检查点，工作区还原到 …`。

95/95 测试通过。

## 仍待讨论（不擅自定）

- Event Tree（`id`/`parent_id`）/ Fork 平行宇宙 / 指定检查点跳转（本次只做线性回退）。
- `workspace/diff` 事件、`tool/progress` 流式事件。
- 影子仓库的容量上限与旧 commit 清理（当前只增不删）。
- `/undo` 之后是否自动重放被撤销轮次的 prompt（当前需要用户重新输入）。
- 跨会话：影子仓库按 workspace 共享，多会话同时运行时的检查点归属。
