# ADR 0035：写时快照（Copy-on-Write Lazy Checkpoints）与极速回滚

> 状态：**已确认并实现**（2026-11-24）
> 解决：消除读/问答/调研轮次中毫无必要的影子 Git 快照 I/O 开销（Windows 下单次 300ms~1.5s），实现无感响应。

## 背景与痛点

ADR 0013 引入了影子 Git 机制，为 `/undo` 提供对话与工作区一致性回滚能力。但原有设计在**每一个** `turn/start` 均无条件执行 `shadow.snapshot()`。

在真实场景中：
- 大量轮次仅是纯文本问答、代码阅读、`grep_files` 搜索或架构规划；
- 子代理 `explore` 本身拥有只读工具集，在 5~10 轮的密集探索中每一轮都在跑无意义的快照；
- Windows 平台下进程派生与文件遍历较重，每次快照耗费 300ms~1500ms，拖慢整体交互流畅度。

## 设计与决策

| # | 决策 | 选定 |
|---|---|---|
| D109 | 快照触发 | **写时懒触发（Copy-on-Write）**：`turn/start` 仅标记状态；仅在首个修改类工具执行前执行快照 |
| D110 | 修改类判定 | `tool.category === "write"`（`write_file`, `edit_file`）以及 `run_script`、`bash` |
| D111 | 事件记录 | 快照生成后追加 `turn/checkpoint` 事件（带 `workspaceCommit`），保持 `.jsonl` 追加模型不变 |
| D112 | 回滚兼容 | `undoLastTurn` 兼容旧版 `turn/start.workspaceCommit` 与新版 `turn/checkpoint`，对只读轮次回滚仅撤对话而不破坏磁盘状态 |

## 实现

1. `src/core/types.ts`：
   - 增加事件类型 `turn/checkpoint`（`turnId`, `workspaceCommit`）。
2. `src/core/loop.ts`：
   - `run()` 移除了每轮 `turn/start` 的同步 `shadow.snapshot`。
   - 增加 `ensureSnapshot(turnId)`：使用 `turnSnapshotTaken` 守卫，保证单轮内仅生成一次写前快照并写入 `turn/checkpoint`。
   - 在 `runOne` 中对写操作工具延迟调用 `ensureSnapshot`。
3. `src/core/checkpoint.ts`：
   - `ShadowRepo` 增加 `headCommit()`。
   - `undoLastTurn` 优先定位最近可见 turn，提取该 turn 的快照 commit 恢复工作区；若为只读轮次则安全跳过磁盘还原。
4. `src/core/session.ts`：
   - `deriveMessages()` 忽略 `turn/checkpoint` 事件，防止对上下文投射产生副作用。

## 验证

- `test/core.test.ts` 新增两组 ADR 0035 单元测试：
  - `ADR 0035: rolls back turns with lazy turn/checkpoint events`
  - `ADR 0035: handles undo on read-only turns without corrupting disk state`
- 全部 72 项 core 测试及全局测试套件全部通过。
