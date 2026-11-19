# ADR 0025：HITL 确认块——补齐缺失的端到端覆盖

> 状态：**已确认并实现**（2026-11-20）
> 承接 [ADR 0020](0020-hitl-confirmation.md)。**不改其交互设计**，补测试 + 修一处重复渲染。

## 起因

用户报「确认框里 `[y] yes` 选不中」。截图时间戳 `20261115-225321`，
而 ADR 0020 的修复提交是 `2026-11-16 00:02`——**截图早于修复**。

所以截图里的症状在当时的版本上确实存在，且已被 ADR 0020 修掉。
但复查发现一个更该修的问题：

> **`test/tui-tty.test.ts`（TTY painter 的端到端测试）里没有任何 HITL 用例。**

ADR 0020 当时的回归测试（`interactive.test.ts`）是**子进程 + 管道 stdin**，
走的不是 painter 路径。真正会被心跳重绘干扰的那条路径，一直没被覆盖。
这就是一个已经修好的 bug 还能被用户反复怀疑的原因——**没有测试证明它好了**。

## 这轮做的事

### 1. 新增 `test/hitl.test.ts`（7 条，走真实 painter）

用 `HARNESS_TTY=1` + mock SSE 服务器驱动**真实的 `cli.ts`**，让 mock 返回
`git push origin main`（`classifyCommand` → `"ask"`），然后喂真实按键，
最后**读会话日志里的 `approval/decision`** 断言——不断言字节流。

| 用例 | 断言 |
|---|---|
| `y` | `accept` |
| `n` | `decline` |
| `a` | `accept_session` |
| `Enter` | `accept`（默认高亮 yes） |
| `→` + `Enter` | `decline`（高亮移到 no） |
| **长命令跨多行** 时按 `y` | `accept` |
| **会话内第二次** 确认 | 两次都是 `accept` |

后两条针对截图特征：确认块占了 3 行、且前面已有多个 exec 块。

### 2. 修掉重复渲染（真实缺陷）

`askInteractive` 在 tty 模式下额外打印了一行

```
  y 允许 · n 拒绝 · a 本会话允许 · ←/→ 或 Tab 选择 · Enter 确认
```

而 `renderConfirm` 已经画了 `allow execution? ›[y] yes [n] no [a] always`。
两个问题：

1. **同一件事说两遍**，违反「布局负责解释」；
2. 这行是 `output.write` **直接写进 painter 画布中间**的，绕过 `drawRegion`
   的行数记账，会让光标几何失步——**这正是"看着像卡住"的观感来源**。

现在 tty 模式下不再打印这行；管道/headless 模式保留旧的 `[y允许 ...]` 文本
（那里没有 keypress 事件，必须靠一行文本 + 回车）。

## 测试里的两个坑（值得记住）

1. **mock 的「第几轮」不能用请求计数器**。预检/重试会消耗计数，导致第一轮
   工具调用被跳过。改为按 `messages` 里**已有的 `role==='tool'` 数量**判断。
2. **mock 是独立长驻进程，`process.env` 在它启动时就固化了**。测试里
   `process.env.MOCK_CALLS = "2"` 对已经跑起来的 mock 无效——第一版因此
   「单独跑通过、一起跑失败」。改为把意图写进 **user prompt**
   （`MULTI` / `LONG` 标记），由 mock 从请求体里读。

## 验证

- `hitl.test.ts` 7/7
- 全量 **205/205**（原 198 + 7），`tsc --noEmit` 干净

## 仍待讨论

- 确认块目前只有 `y/n/a` 三选一，**没有「本次拒绝并中止整个任务」**的语义
  （`cancel` 已存在但未暴露给按键）。要不要加第 4 个选项？
- 长命令的 summary 在窄终端会折行占 3+ 行，是否改成只显示前 N 个字符 + `…`。
- 确认块是否需要在等待超过 N 秒后自动提示「可按 n 拒绝」。
