# ADR 0019：欢迎页（Welcome Screen）

> 状态：**已确认并实现**（2026-11-15）
> 承接 [ADR 0018](0018-swiss-minimal-tui.md)（瑞士极简 TUI）。不改变其三条铁律。

## 问题

启动后只有一个 3 行横幅：说了"我在哪"，没说"我能干什么"。用户必须 `/help` 才知道
有什么能力，也看不出当前会话加载了哪些 skill / MCP、有没有历史会话可续。

## 设计目标：欢迎页回答三个问题

借用 Claude Code / Codex / Aider 的做法——启动页是**能力清单**，不是品牌墙：

| 问题 | 页面给什么 |
|---|---|
| 我是什么？ | `HARNESS · <model> · <permission> · thinking` |
| 我能干什么？ | `│ tools N` / `│ skills …` / `│ mcp …` / `│ web …`（**真实加载状态**） |
| 我在哪 / 下一步？ | cwd、session id、近期会话、常用命令 |

## 实现（`renderWelcome` in `src/ui/ui.ts`）

仍严格守 ADR 0018：**零 emoji、零封闭方框、无行尾空格**，靠 `│` 导轨与留白分区。

```
  HARNESS  ·  LongCat-2.5  ·  workspace-write  ·  thinking
  ──────────────────────────────────────────────────────────────
  │ tools     9
  │ web       unavailable for this model

  C:\Users\liangyuan\code\wwitness-workplace
  session 880625be  ·  recent c39808c0 (now), c85d53b5 (2h)

  /help     commands                /model    switch provider
  /undo     revert turn             /memory   notes
  /attach   add files               /new      fresh session
```

### 数据来自真实状态（不是写死的文案）

`printBanner` 每次启动都查询实际状态：

- `buildTools(cfg).length + mcp.getTools().length` → 真实工具数
- `skills.list()` → 已加载 skill 名（**空则不显示该行**）
- `mcp.getStatus()` 过滤 `connected` → `name(toolCount)`
- `Session.list(cfg)` 去掉当前会话、取最近 3 个 → `id (相对时间)`

### 三个刻意的取舍

1. **空能力不显示**。skill/MCP 为空时整行省略，而不是印 `skills none`——
   占位噪音违反"布局负责解释"。
2. **`web off` 说成 `unavailable for this model`**。LongCat 本就没有联网端点，
   写 `off` 会让人以为是自己关掉的。
3. **窄屏降级**：`< 76` 列时命令区压成一行（只留命令名），品牌行按
   **brand > model > permission > thinking** 优先级逐个尝试添加，
   放不下就舍弃低优先级片段，**保证永不溢出**。

## 测试

`welcome.test.ts`（7 条）：

- 三个问题各自的字段都在；
- **空 skill/MCP 不打印 `none` 噪音**；
- `web=off` 显示为 `unavailable for this model` 而非 `off`；
- 有 `│` 导轨、**无方框、无 emoji**；
- **任何行无行尾空格**（60/100 列都验）；
- **窄屏降级**：60 列下丢掉描述、保留命令名，且**每行宽度 ≤ 60**；
- 80/100/120 列均不溢出。

实测发现并修掉一个真实溢出：60 列时品牌行达 61 列，改用优先级裁剪后为 58 列。

153/153 测试通过（新增 7 条）。

## 仍待讨论（不擅自定）

- 是否显示 git 分支 / 未提交改动数（需读工作区 git 状态，启动会慢一点）。
- 近期会话是否支持直接 `/resume <id>` 点选（当前只展示）。
- 品牌行是否要做一次性的渐显动画（当前立即输出，避免启动拖沓）。
- `--demo` 是否也回放欢迎页。
