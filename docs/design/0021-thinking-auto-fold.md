# ADR 0021：思考链按行数自动折叠

> 状态：**已确认并实现**（2026-11-16）
> 触发：用户提出「希望思考链输出不超过多少行就自动折叠」。
> 承接 [ADR 0018](0018-swiss-minimal-tui.md)（瑞士极简 TUI）/ [ADR 0007](0007-tui-statusbar.md)。
> 不改变 0018 的三条铁律（零 emoji、零封闭方框、无行尾空格）。

## 问题

`renderThinking()` 在**整个流式思考期间全文展开**，只在 `turn_end` 时才收成一行
`thought for Ns`。长推理（DeepSeek thinking / LongCat 长 CoT）会在等待期间持续刷屏，
把用户输入、工具输出甚至 HITL 确认块顶出可视区。用户希望的是「超过 N 行就自己收起来」。

另外发现一个**死配置**：`cfg.foldReasoning`（`HARNESS_FOLD_REASONING=off`）从 loader 读出后
从未被渲染层使用，`ViewState.endTurn()` 无条件 `collapsed = true`。

## 决策

| # | 决策 | 选定 |
|---|---|---|
| D63 | 计什么「行」 | **按终端宽度 wrap 后的行数**，不是 `\n` 数 —— 一行 1000 字也该折叠 |
| D64 | 默认阈值 | **6 行**（`head` 之外），超过才折叠；恰好 6 行不折 |
| D65 | 折叠形态 | 保留前 N 行 + 一行 `… M more lines · ctrl+r expand · /fold <n>`；**不是**收成一行 |
| D66 | 与展开键关系 | `Ctrl+R` 仍可看全文；展开态不受阈值影响 |
| D67 | 总开关 | `HARNESS_FOLD_REASONING=off` / `/fold off` / `--thinking-max-lines 0` 彻底不折（含 turn 结束后） |
| D68 | 数据完整性 | 只影响 TUI 渲染；**JSONL 事件日志、`--json`、`--print` 里思考全文不变** |

## 实现

| 位置 | 改动 |
|---|---|
| `core/types.ts` | `Config.thinkingMaxLines: number` |
| `core/config.ts` | `intOr()`（非负整数、0 有意义、上限 200）；`HARNESS_THINKING_MAX_LINES` 默认 6 |
| `ui/state.ts` | `ViewState.thinkingMaxLines`、`foldReasoning`；`endTurn()` 尊重总开关 |
| `ui/ui.ts` | `renderThinking()` 对 `wrap()` 结果切片 + 提示行；collapsed 分支也尊重总开关 |
| `cli.ts` | 构造 Renderer 时注入；`/fold [n|off]` 实时改阈值并重绘；`/status` 显示 `fold=N|off`；`/help` 列出；`--thinking-max-lines <n>` |
| `.env.example` | 新变量说明 |

### 三种配置入口（优先级由 `loadConfig` 统一决定）

```bash
HARNESS_THINKING_MAX_LINES=3        # .env / 环境变量
witness --thinking-max-lines 3      # 单次启动
/fold 3                             # 会话中实时改（不重启）
/fold off                           # 完全关闭折叠
Ctrl+R                              # 临时展开看全文
```

### 刻意不做

- **不收成一行**：思考还在流，用户需要看到「它正在想什么」，前 N 行 + 隐藏计数比
  一行 `thought for` 信息量更大；收成一行的行为保留给 `turn_end`。
- **不改事件日志 / 不做截断**：折叠是纯视觉，全文仍进 JSONL，可回放、可 eval。
- **不做 head+tail**：思考是线性流，尾部还没产生；只保留头部。
- **不引入新的渲染依赖**：沿用 `wrap()` 与现有 T 调色板，零新增依赖。

## 测试

- `ui.test.ts` +7：超阈值折叠、恰好等于阈值不折（off-by-one）、Ctrl+R 展开、
  `0` 关闭、**按 wrap 行数计**、折叠行无行尾空格、总开关 off 时 `endTurn()` 不折。
- `core.test.ts` +1：默认 6、`0` 有效、env 覆盖、非法值回退、上限 200、overrides 优先。
- `interactive.test.ts` +1：真实 CLI 子进程跑 `/fold` 全套交互。

`pnpm check` / `pnpm build` 通过；`pnpm test` **165/165** 通过。

## 仍待讨论（不擅自定）

- 是否按「字符数」而非行数折叠（CJK 宽度已支持，但超长单行仍会占多行）。
- 阈值是否随终端高度自适应（当前固定行数；`TERM_COLS()` 只用于宽度）。
- 折叠后是否把隐藏内容写入 `/memory` 之类的可查入口（当前需 Ctrl+R）。
