# ADR 0009：里程碑 P3/P2 — 文件写锁队列 + 实时插话

> 状态：**已确认并实现**（2026-11-08 与用户逐题讨论，P3/P2 均选推荐项）
> 承接 [ADR 0006](0006-interaction-ux.md)（交互 UX）/ [ADR 0008](0008-ptc.md)（PTC）。
> 三者一起构成这一轮「稳定性 + 手感 + 效率」的补强。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D31 | 实施顺序 | **P3 → P2 → P1**（先低风险锁稳定性，再增量插话，最后碰最重的 PTC） |
| D32 | P2 插话时机 | **思考 + 工具 + 回答全程可插话** |

## P3：基于文件的写入互斥队列（D31）

### 问题

模型并行调用多个文件工具时（同时改同目录的依赖/关联文件），朴素并发会
**读脏数据 + 相互覆盖**（last-write-wins）。

### 实现

`src/core/pathlock.ts` — 按**规范化绝对路径**的读写锁队列：

- **读工具**（`read_file` / `glob` / `grep` / `list_dir`）持**共享锁**：读读可并发。
- **写工具**（`write_file` / `edit_file`）持**独占锁**：写与任何重叠锁互斥。
- **目录作用域**：目录上的锁覆盖其后代（`overlap()` 同时比较相等与祖先关系），
  所以 `glob` 扫一个目录时，其内文件不会被并发写坏。
- **大小写归一**：Windows 文件系统大小写不敏感，`norm()` 在 win32 下 `toLowerCase()`，
  否则 `c:\a\b.ts` 与 `C:\a\b.ts` 会被当成两把锁而绕过互斥（2026-11-08 复审补修）。
- **模块级单例**：队列跨批次、跨 turn、跨 parallel chunk 持久，天然排队。
- 工具 `execute` 因此可以是异步（`ToolResult | Promise<ToolResult>`）——`loop.ts`
  本来就用 `Promise.resolve(tool.execute(...))` 包了，无需改动调度。

### 与已有 `parallel` 标志的关系

`bash` / `write_file` / `edit_file` 已是 `parallel:false`（串行），所以**同一批次内**
写本已有序。pathlock 补的是**读写相交**与**目录级共享**的正确性，并为将来若把写工具
改成 `parallel:true` 预留安全底座。**不移除 `parallel` 语义**，两者叠加。

### 测试

`overlap` 判定（同路径 / 目录含后代 / 兄弟文件不冲突 / **Windows 大小写同一性**）、
三并发写串行（maxActive=1）、三并发读并行（maxActive>1）、写阻塞重叠读的顺序断言。

## P2：CLI 实时插话（Live Steering，D32）

### 问题

原先运行中 `rl.pause()`，用户完全被锁死：看到模型走偏只能 Ctrl+C 推倒重来。

### 实现

- `AgentLoop.runTurn` 在**每个 step 边界**（工具批次执行完、下一次模型请求前）
  排空 steering 队列：
  - 落 `inbox/splice`（`target: "next-step"`）供审计/回放；
  - 同时追加一条 `item/user`，让**下一次请求**就带上矫正文本。
- `RunInput.steering?: () => string | undefined` 是既有的挂点（原本只在整轮结束后轮询），
  现在**同轮内也生效**——这是「全程可插话」的核心。
- CLI 侧：运行中不再 `rl.pause()` 阻塞；非 `/` 的输入行进 `InteractiveState.pushSteer()`，
  并在屏幕上回显 `⚠ 已注入矫正：…`。`/` 开头仍按斜杠命令处理（可随时切模型/思考）。
  - ⚠️ **落地踩坑（2026-11-08 复审发现）**：第一版虽然写了「不再 pause」，但 `rl.pause()`
    实际残留未删。`rl.pause()` 会停止消费 stdin，`'line'` 事件直到 run 结束才触发，此时
    `state.running` 已被 `finally` 置空 → 插话被当成**下一轮全新 prompt**，P2 完全失效。
    已删除 pause/resume，并补 **真实交互回归测试**（慢响应 mock + 运行中打字），
    反向验证：恢复 `rl.pause()` 该测试立刻失败。

### 语义边界

- `steering`（next-step）优先于 `followUp`（next-turn）；这是既有双 inbox 语义，未改。
- 插话**不会**中断正在跑的工具——它在 step 边界生效，避免半途杀死工具造成副作用未知。
- 要立刻停，仍用 Ctrl+C（ADR 0006 保留）。

### 测试

集成测试 `steer` 场景：step1 请求工具 → 插话 → 断言**第 2 次请求**的 messages 里
同时含 `tool` 结果与含矫正文本的 `user` 消息，且总请求数恰为 2。

**端到端交互测试**（2026-11-08 复审后补）：慢响应 mock server + 真实 CLI 子进程，
运行中经 stdin 打入插话 → 断言输出出现 `已注入矫正` 且模型继续完成 `STEER-ACK`。
这条测试**能真正抓住 `rl.pause()` 残留**：临时恢复 pause 后该测试立即失败。

## 不改变

- 事件日志 schema / `--json` / `--print` 输出格式不变。
- Ctrl+C 策略、审批记忆 `a`、多行输入、压缩、死循环检测、`/model`、`/think` 全部保留。
- 工具数量不因 P3/P2 改变（仍 DeepSeek 11 / LongCat 9）。

## 仍待讨论

- 写工具是否要开放 `parallel:true`（当前保守串行）。
- 插话的多条排队是否要合并/去重。
- 目录锁粒度在超大 monorepo 的队列延迟表现（需真实项目压测）。