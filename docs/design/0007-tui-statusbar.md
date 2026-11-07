# ADR 0007：TUI 美化（Hermes 状态栏型）+ /model 切换 + 默认 LongCat

> 状态：**已确认**（2026-11-07 与用户逐题讨论，4 题均选推荐项）
> 承接 ADR 0004（双 provider）/0006（交互 UX）。原则不变：影响使用效果的决策先问用户。

## 参考依据

- [Hermes CLI 界面文档](https://hermes-agent.nousresearch.com/docs/zh-Hans/user-guide/cli)：
  欢迎横幅 + **持久状态栏**（模型名 / token 用量 / 彩色上下文进度条 / 时长 / 权限）、
  工具进度流 `┊ 💻 terminal (0.3s)`、`/model` 斜杠命令、状态栏按终端宽度自适应。
- Claude Code：极简逐行、工具折叠（我们原有形态）。
- Codex：Rust/Ratatui 全屏 alt-screen 面板（**本次明确不选**，改动过大）。

三家差异已对比，用户选 **Hermes 状态栏型**。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D24 | 风格取向 | **Hermes 状态栏型**：欢迎横幅 + 持久状态栏 + 工具带耗时；**不做全屏 alt-screen** |
| D25 | 状态栏内容 | **模型 + token 用量/上下文窗口 + 彩色进度条 + 会话时长 + 权限模式** |
| D26 | 切模型 | **`/model` 斜杠命令**（`/model` 看列表、`/model longcat\|deepseek` 切换），即时生效、当前会话保留 |
| D27 | 默认 provider | **代码默认 + `.env` 一起改为 `longcat`**（`pnpm dev` 默认龙猫） |

## 实现约束

### 状态栏（D24/D25）
- readline 逐行模式下用**单行重绘**实现持久状态栏：`\r` + 清行 + 重写，
  **不进入 alt-screen**（避免 Codex 式全屏复杂度，且不破坏 `--json`/`--print`）。
- 布局（宽终端 ≥ 76 列完整版）：
  ```
   longcat/LongCat-2.5 │ 12.4K/1024K │ [████░░░░░] 12% │ 3m12s │ workspace-write │ ⏳thinking
  ```
  窄终端（< 76 列）自动降级为紧凑版：只留模型 + 进度条 + 权限。
- 颜色阈值（抄 Hermes）：<50% 绿 / 50–80% 黄 / 80–95% 橙 / ≥95% 红。
- 数据来源：`ContextManager.estimateTokens(session)` / `cfg.contextWindow` /
  `Date.now() - sessionStart` / `cfg.permissionMode` / `cfg.thinking`。
- 状态栏在 `agent_start`、每次 `tool_end`、`turn_end`、`agent_end` 时刷新；
  **流式 text_delta 期间不重绘**（否则会打断逐字输出）。
- 工具流改为 `┊ 图标 工具名 (耗时)` 形式，带成功/失败色。
- 欢迎横幅：一行品牌 + 模型/provider/工作区/工具数/会话 ID，用 box-drawing 边框。

### `/model`（D26）
- `/model` → 列出 `deepseek` / `longcat`（标出当前 `*`）与各自模型 ID。
- `/model longcat` / `/model deepseek` → 切换 `cfg.provider` 及派生的
  `model` / `baseURL` / `contextWindow` / `supportsReasoningEffort` / `supportsWebTools` / `apiKey`。
- **当前会话保留**（不清空日志、不新建 Session）；已发生的历史照常回传。
- 切换后下一轮请求生效；`request/header` 记录新的 provider。
- 工具集随 provider 变化（LongCat 8 个 / DeepSeek 10 个）—— `AgentLoop` 每次 run 重建 tools，
  故天然生效；状态栏工具数同步刷新。
- 启动时 `--provider` 仍可覆盖；`/model` 只改当前进程。
- 密钥：切到某 provider 时若对应 key 缺失，给出明确报错，**不静默降级**。

### 默认 LongCat（D27）
- `config.ts` 的 `parseProvider()` 默认返回 `longcat`（原 `deepseek`）。
- `.env` 的 `HARNESS_PROVIDER=longcat`。
- `.env.example` 与 README 同步；`--provider deepseek` 仍可切回。
- **ADR 0001 的 D1 因此被 D27 覆盖**（记录在此，避免后续误读）。
- 测试里显式传 `provider` 的地方不受影响；CLI 测试显式设 `HARNESS_PROVIDER=deepseek` 保持确定性。

### 保持不变
- 事件日志 / `--json` / `--print` 输出格式**完全不变**（状态栏只影响交互 TUI）。
- `/think`、`a` 审批记忆、Ctrl+C 策略、Ctrl+R 思维链展开（ADR 0006）全部保留。
- `max_tokens` 仍不设（ADR 0005）。

## 仍待讨论（不擅自定）

`--json` 字段版本 / `AGENTS.md` 多文件合并 / resume 的 CLI 形态 / 压缩后重注入内容 /
MCP / ACP / Web / 跨会话记忆 / 插件系统 / 是否引入 Ink 或 bubbletea 级 TUI 框架。
