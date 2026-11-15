# ADR 0018：瑞士排版极简 TUI（Swiss Typographic Minimalism）

> 状态：**已确认并实现**（2026-11-15 与用户讨论）
> 参照：Linear / Vercel / Claude Code 的终端美学。
> 承接 ADR 0006（交互 UX）/ ADR 0007（TUI 状态栏）。**本条取代它们的视觉部分。**

## 三条铁律

1. **零 Emoji、零 Nerd Font 图标**。所有引导只靠排版、字重、缩进与基础几何符号
   （`● ○ · › │ ┆ ┃ ─`）。
2. **拒绝封闭方框**。不用 `╭─╮╰─╯` 包住任何内容 —— 闭合右边框会被终端拖选复制
   一起带走，破坏"鼠标划选复制代码"的原生体验。改用**左侧单竖线导轨 + 留白**。
3. **克制色彩**。90% 是冷灰阶，只在状态点、Diff、权限拦截处用低饱和强调色。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D55 | 技术路线 | **TS 原地升级**（不引入 Ink/React，保持 5 个依赖） |
| D56 | 改造范围 | **彻底重构为 theme/state/ui/events 四模块** |
| D57 | Demo | **要 `--demo` 离线回放**，不调 API |

## 实现

### 模块结构（`src/ui/`）

| 文件 | 职责 |
|---|---|
| `theme.ts` | TrueColor(RGB) 调色板、字重原语、几何符号表、CJK 宽度计算 |
| `state.ts` | 视图状态（思考流/工具/确认/答案），**与 agent 状态无关** |
| `ui.ts` | 纯渲染函数：header / stream / tools / diff / confirm / composer / footer |
| `events.ts` | 键盘归一化 + **Windows 按键防抖** + 终端 raw mode 恢复守卫 |
| `demo.ts` | 离线状态流回放（`witness --demo`） |

`cli.ts` 的旧 `Renderer`（355 行，含方框/emoji）被替换为薄封装，内部驱动
`ViewState` + `ui.ts`，`handle(StreamEvent)` 接口保持不变。

### 调色板（TrueColor，不受 PowerShell 16 色影响）

```
primary   #E4E4E7  Zinc 200      secondary #A1A1AA  Zinc 400
muted     #52525B  Zinc 600      gutter    #27272A  Zinc 800
accent    #38BDF8  Sky 400       success   #4ADE80   danger #F87171
warning   #FBBF24  Amber 400     addBg #052E16  delBg #450A0A
```

`NO_COLOR` / `FORCE_COLOR=0` 或非 TTY 时自动降级为纯文本，`--json` / `--print`
输出保持干净。

### 四个核心视图

- **Header**：2 行。第 1 行 `HARNESS · <model> · <branch>` + **右对齐**上下文用量；
  第 2 行一条极暗细线。无方框。
- **Stream**：用户输入 `›` + Bold；思考流 `┆` 导轨 + Italic Muted，结束后折叠成
  `┆ thought for 1.8s`；工具块 `● <name>  <target>` + 右对齐耗时/`+N -M`，
  内容用 `│` 导轨展开、**右侧完全开放**；`edit` 渲染行号对齐的 inline diff
  （红字+极暗红底 / 绿字+极暗绿底）。
- **HITL**：琥珀色粗导轨 `┃`，`confirm <summary>` + `allow execution?  ›[y] yes [n] no [a] always`。
- **Composer / Footer**：细线分隔、`›` 提示符、下方一行小写 muted 快捷键（`·` 分隔）。

### 工程约束（PowerShell 体验）

1. **按键防抖**：`events.ts` 丢弃 8ms 内重复的同一按键，压制 Windows 终端的
   press/repeat 冗余事件。
2. **零闪烁**：`paint()` 只重绘自己拥有的一小片区域 —— 光标上移 N 行、逐行
   `\x1b[2K` 清行重写、必要时 `\x1b[J` 收尾。**不调用 clear()，滚动历史不被破坏。**
3. **复制友好**：**任何行都不输出尾部空格**（有测试锁定），拖选代码不被污染。
4. **异常安全**：`installTerminalGuards()` 在 `exit` / `SIGINT` / `SIGTERM` /
   `uncaughtException` 全部路径恢复光标与 raw mode。

## 被移除的东西

审计并清除了全部 emoji 与方框字符：

- emoji：`📎 🔍 📄 ⚑ ☑ ⚡ ◈ ▸`
- 方框：`╭ ╮ ╰ ╯`
- 替换：`✓→+`、`✗→x`、`⚠→!`、`↻→~`、`↩→<`、`⇡→^`

`markdown.ts` 的代码块从封闭圆角框改为 `│` 单轨 + 可选 `┆ 语言` 标签。

## 测试

- `ui.test.ts`（15 条）：header 右对齐与 `m` 单位、**无方框/无 emoji**、
  **无行尾空格**、思考折叠与 Ctrl+O 展开、工具块几何与耗时、inline diff 的
  `+N -M`、HITL 三选项与选中态、footer 文案、`wrap()` 宽度（含 CJK）。
- 交互测试改为断言新 banner（不再是 `/think` 提示行与 `╭` 框）。
- **新增 `vitest.config.ts`**：`fileParallelism: false`。多个测试套件都会调用
  `git`（/undo 影子仓库）与 CLI 子进程，完全并行会在 Windows 上争抢索引锁，
  产生"单独跑通过、并发就失败"的假失败。串行后 146/146 稳定通过。

## 仍待讨论（不擅自定）

- 补全列表（`/` 与 `@` 触发的弹层）目前只有渲染函数，**尚未接入输入循环**。
- 输入框多行自动延展（当前仍是 readline 单行 + `\` 续行）。
- 60fps 丝滑度：当前按 90ms 心跳重绘，未做真正的 cell-diff 双缓冲。
- `--demo` 之外的动画帧率与 `NO_COLOR` 下的观感需要在真实 Windows Terminal 复核。
