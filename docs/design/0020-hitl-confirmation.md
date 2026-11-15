# ADR 0020：HITL 确认块真正可操作

> 状态：**已确认并实现**（2026-11-15）
> 触发：用户实测反馈「harness 弹出询问 yes or no 时，这个 yes 我选中不了」。
> 承接 [ADR 0006](0006-interaction-ux.md)（审批粒度）、[ADR 0018](0018-swiss-minimal-tui.md)（HITL 视觉）。
> 不改变 0018 的三条铁律，也不改变 ADR 0006 的审批语义（`y`/`a`/`n`、会话记忆）。

## 问题

0018 把权限拦截画成了一个带选中态的块：

```
  ┃ confirm  执行命令：curl ...
  ┃ allow execution?   ›[y] yes   [n] no   [a] always
```

但 `›` 只是**装饰**：`ViewState.confirm.selected` 没有任何按键驱动，真正收答案的仍是
`askInteractive()` 里的 `rl.question()`。三个后果叠加：

1. **spinner 抢屏幕**：`Renderer` 每 90ms 整屏重绘 live region，把 `rl.question()`
   的提示和 readline 回显的字符一起擦掉，看起来像「按键没反应」。
2. **Enter 选不中 yes**：对着高亮的 `[y] yes` 按回车，readline 交出的是**空字符串**；
   旧解析是

   ```ts
   if (a === "y" || a === "yes") return "accept";
   if (a === "a" || a === "always") { ...; return "accept_session"; }
   return "decline";            // ← 空串落到这里
   ```

   于是**「确认」被静默判成拒绝**。用户会话日志里那条 `approval/decision: decline`
   （随后工具返回「用户拒绝了此次命令执行」）就是这么来的。
3. **回答被当成新指令**：ADR 0009 要求运行期间 readline 不 pause，`rl.on("line")`
   会把审批期间的 `y` 当作新 prompt（甚至 steering 插话）消费掉。

## 决策

| # | 决策 | 选定 |
|---|---|---|
| D58 | 确认期间渲染 | **冻结 spinner**，确认块是唯一权威输入区；结束后恢复动画 |
| D59 | 输入方式 | **单键 `y`/`n`/`a` 立即生效**，无需回车；`Tab`/方向键移动高亮，`Enter` 提交高亮项，`Esc` 拒绝 |
| D60 | 空回答语义 | **等于选中当前高亮项**（默认 `[y] yes`），绝不静默 decline |
| D61 | 审批期 stdin 归属 | **`rl.on("line")` 优先交给 pending confirmation**，不进 prompt/steering 路径 |
| D62 | 非 TTY | 管道/测试/CI 沿用 `[y允许 ...]` 文本行，保持 `--json` 与 paced-stdin 测试契约 |

## 实现（`src/cli.ts`）

- `InteractiveState.pendingConfirm`：`{ resolve(answer) }`，一次只有一个待确认。
- `Renderer`：`beginConfirm(summary)` 停 spin + 画块；`moveConfirm(delta)` 循环移动
  `selected ∈ {0,1,2}`；`confirmSelected()`；`endConfirm()` 清块、按需恢复 spin。
- `askInteractive()`：TTY 下挂 `keypress` 监听，`y`/`n`/`a` 直接 resolve（`Enter` 留给
  `line` 事件，从而拿到空串并走 D60）；按键前用 `clearConfirmEcho()` 清掉 readline 的
  单字符回显，避免残留字符混进下一条 prompt。
- 决策映射：`""` → 当前高亮项；`y|yes` → `accept`；`a|always` → `accept_session`；
  `c|cancel` → `cancel`（此前 `cancel` 那个分支永远不可达）；其余 → `decline`。
- `accept_session` 仍按 `signature(name, reason)` 记入 `sessionApprovals`（ADR 0006 / D21）。
- 顺带修同源问题：`/remember` 的 `[y/n]` 现在也认完整单词 `yes`（原来只认 `y`）。

### 刻意不做

- **不引入 raw mode / Ink**：`node:readline` 已经提供 `keypress`，保持 5 个运行时依赖。
- **不把 `--json` / `askJson()` 改成可交互**：headless 一律 fail closed（`decline`）。
- **不用 `rl.question(signal)` 取消**：会留下 `line` 缓冲与旧 prompt，反而更脏。
  改用 `pendingConfirm` 显式交接。

## 测试

`test/interactive.test.ts` 新增 3 条真实 CLI 子进程回归（自建无状态单审批 mock server，
按会话日志里的 `approval/decision` 断言，而不是只看 stdout 文案）：

- `Enter` 提交默认高亮 `[y] yes` → `accept`（**这条专门锁死本次 bug**）；
- 输入 `y` → `accept`；
- 输入 `n` → `decline`（拒绝仍 fail closed，防止修过头）。

`pnpm check` / `pnpm build` 通过；`pnpm test` **156/156** 通过（新增 3 条）。

## 仍待讨论（不擅自定）

- 是否让鼠标点击确认块也能选择（需终端 SGR 鼠标上报，Windows Terminal 兼容性待验）。
- 是否给 `a`（本会话允许）加二次确认，避免长任务里误开整类命令。
- 高亮是否允许数字键 `1/2/3` 直选。
