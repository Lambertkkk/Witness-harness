# Witness Desktop

Windows-first desktop client for [witness-harness](../llm-harness).

Electron shell + React 19 + Tailwind v4 + Radix (shadcn pattern) + xterm.js,
driven by a single event stream — no component holds sample data.

---

## 运行

前置：`../llm-harness` 与本地都已 `pnpm install`。

```powershell
# 演示模式：MockAdapter 回放一份事件流，不需要 API key
pnpm dev:electron

# 实时模式：接真实 harness
$env:HARNESS_PROVIDER='deepseek'
pnpm dev:electron
```

顶栏右侧 `Mock` / `Live` 可随时切换，选择持久化在 localStorage。

```bash
pnpm test        # 前端回归测试（reducer + markdown）
pnpm build       # tsc -b && vite build
pnpm typecheck   # tsc --noEmit
```

> Windows 注意：若 shell 设了 `ELECTRON_RUN_AS_NODE=1`，直接跑 electron.exe 会变成纯 Node。
> 主进程已对 spawn 的 harness server 显式设置该变量，但启动客户端本身时要先清除它。

---

## 架构

```
HarnessEvent[] ──▶ reducer ──▶ AppState ──▶ 纯渲染组件
       ▲
       │
  HarnessAdapter (接口)
   ├── MockAdapter  ── fixture.ts（可重放脚本）
   └── RealAdapter  ── Electron IPC ──▶ stdio JSON-RPC ──▶ witness --server
```

- **唯一真源**：`src/types/harness.ts` 的 `HarnessEvent` 联合类型
- **唯一 reducer**：`src/state/reducer.ts`，纯函数，有测试覆盖
- **适配器切换**会彻底重置状态，避免两条流混在一起

详见 [DESIGN-SPEC.md](./DESIGN-SPEC.md)（信息架构、token、事件映射、三段时序）
与 [SELF-CHECK.md](./SELF-CHECK.md)（逐条验收与未实现项）。

---

## 界面

三栏工作台，1440×900，中/右可拖拽分割（比例持久化）：

| 区域 | 内容 |
| --- | --- |
| 左 | 项目分组的会话列表、5 种状态点、按状态筛选、右键置顶/归档 |
| 中 | 对话流 + 输入框 |
| 右 | Changes / Files / Terminal / Preview |

对话流节点：用户气泡、助手 Markdown（标题/列表/引用/代码块）、思考折叠、
工具行（状态点 + 参数预览 + 耗时 + 展开看参数与输出）、审批卡、错误卡。

输入框：多行自适应、`@` 引用、`/` 命令、拖拽附加、token 估算、运行中变「中断」。
Enter 发送做了 IME 保护（`isComposing` + `keyCode 229`），中文输入不会误发。

快捷键：`Ctrl/⌘+K` 命令面板、`Ctrl/⌘+\` 折叠侧栏、`Ctrl/⌘+,` 设置、`Esc` 关闭浮层。

---

## 终端

右侧 Terminal 是**真 PTY**，不是模拟：

- `node-pty` 跑在 harness server（Node 22），避开 Electron ABI 问题
- 协议：`terminal/create · input · resize · close · replay` + `terminal/output · exit`
- 环境变量脱敏：不把 API key 传给交互 shell
- 退出时清理整棵 PTY 树，不留孤儿 shell

---

## Modern Web Guidance

写前端前按 `~/.dsh/AGENTS.md` 检索并采用了：
`dark-mode`、`css-layout`、`html`、`tabs`、`accessibility`、
`browser-ui-theming`、`ime-safe-enter-submit`、`dialog`、`performance`。

**未采用** `focusgroup`（非 Baseline、未进 React 类型）——改用标准 ARIA tabs。
**未采用** `scroll-initial-target`（仅 Chromium 133+）——改用 JS 滚底。

文案遵循「布局负责解释」：无区块副标题、无解释性 helper text、无 emoji 图标。

---

## 已知限制

见 [SELF-CHECK.md](./SELF-CHECK.md) H 节。要点：面板标签拖出成独立窗格未做；
安装包未签名（SmartScreen 可能提示）；Trae/WorkBuddy 登录插件与
PPT Master 技能只从本机目录加载、安装包不内置；语音 SenseVoice
模型（约 242MB）首次使用时按需下载。
