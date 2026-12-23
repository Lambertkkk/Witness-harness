# Witness Desktop

[返回总览](../README_ZH.md)

Windows 优先的桌面客户端，与同仓的 [witness-harness](../README_ZH.md) 服务端共用同一引擎：没有演示数据、没有假按钮——界面上的每个控件都接真实能力。

技术栈：Electron 45 + React 19 + Tailwind v4（shadcn 模式的 Radix 组件）+ xterm.js。渲染层由一条事件流驱动：`HarnessEvent → reducer → AppState → 纯渲染组件`。

---

## 运行

前置：仓库根目录与 `desktop/` 都已 `pnpm install`。

```powershell
# 开发模式：Vite 热更新 + Electron，自动拉起同仓服务端（../src）
cd desktop
pnpm dev:electron

# 构建验证
pnpm build          # 令牌生成 + tsc -b + vite build
pnpm test           # 前端回归测试（reducer / markdown / 组装器等）
pnpm run check:ui   # 设计令牌 lint
```

打包安装包（NSIS）：`pnpm run dist:win`，流程与产物说明见 [PACKAGING.md](./PACKAGING.md)。

> Windows 注意：若 shell 里设了 `ELECTRON_RUN_AS_NODE=1`，直接运行 electron.exe 会变成纯 Node。主进程已对拉起的 harness server 显式设置该变量；启动客户端本身前请先清除它。单实例锁保证重复点击快捷方式只是唤回已有窗口（含托盘隐藏状态）。

---

## 架构

```
HarnessEvent[] ──▶ reducer ──▶ AppState ──▶ 纯渲染组件
       ▲
       │
  HarnessAdapter（接口）
   └── RealAdapter ── Electron IPC ──▶ stdio JSON-RPC ──▶ witness --server
```

- **唯一真源**：`src/types/harness.ts` 的 `HarnessEvent` 联合类型；
- **唯一 reducer**：`src/state/reducer.ts`，纯函数，行为由测试锁定；
- **终端输出不在 React 状态里**：独立的外部 store（`src/lib/terminalStore.ts`）按终端 id 订阅，避免每个 PTY 分片触发全应用重渲染；
- **转录窗口化**：只挂载最近 80 个节点、按节点 key 锚定滚动位置，长会话切换不冻结；
- **设计令牌单源**：`src/ui/token-values.mjs` 生成 `src/styles/tokens.css`，`check:ui` 扫描全部源码（TS/TSX/CSS/MJS）拦截样式字面量，8 套主题共用一套语义令牌。

详见 [DESIGN-SPEC.md](./DESIGN-SPEC.md)（信息架构、token、事件映射、三段时序）与 [SELF-CHECK.md](./SELF-CHECK.md)（逐条验收与未实现项）。

---

## 界面

三栏工作台（左会话栏可折叠，中对话区，右工作面板可开合、宽度可拖，产物持久化）：

| 区域 | 内容 |
| --- | --- |
| 左 | 项目分组的会话列表、5 种状态点、全文搜索（服务端片段）、置顶/归档/重命名、相对时间实时更新 |
| 中 | 对话流 + 输入框（@ 引用、/ 命令、图片粘贴与拖拽、语音听写、思考强度、权限/沙箱、按回合切换模型） |
| 右 | 总览 / 变更 / 文件 / 终端 / 浏览器 / 交付物 / 预览 / 进度 / 插件 / MCP |

对话流节点：用户气泡、助手 Markdown（标题/列表/引用/表格/代码块）、思考折叠、活动组（默认折叠）、工具行、内联终端卡（展开时才出现）、审批卡、交付物卡（仅最终产物）、错误卡。首条用户消息后由服务端生成会话标题；空会话不保存、不列表。

输入框：多行自适应、IME 安全的 Enter 发送（`isComposing` + keyCode 229）、运行中发送自动排队为下一轮；↑↓ 回调历史按编辑方向正确翻页。

快捷键：`Ctrl/⌘+K` 命令面板、`Ctrl/⌘+\` 折叠侧栏、`Ctrl/⌘+,` 设置、`Ctrl+Alt+Shift+A` 区域截图（主）。

---

## 终端

真 PTY，不是模拟（底部条与右侧坞位两种形态，切换不丢会话）：

- `node-pty` 跑在服务端进程（Node 22），避开 Electron ABI 问题；打包时只带 win32-x64 预构建
- 协议：`terminal/create · input · resize · close` + `terminal/output · exit`，输出缓冲有块数与字节双上限
- bash 工具输出镜像进当前终端标签；对话里的 bash/run_script 有按需展开的终端卡（命令、输出预览、在终端运行、将结果发回对话）
- 环境变量脱敏：不把 API Key 传给交互 shell；退出时清理整棵 PTY 树

## 浏览器与电脑操作

- **内置浏览器**：后台 `WebContentsView`，模型可导航/快照/脚本/截图；`file:` 导航在主进程与服务端双层围栏到工作区；页面无 preload 桥，网页内容没有任何客户端 API 面。
- **Computer Use**：截图坐标系（按截图时刻的缩放比映射回屏幕像素）、按前台应用的审批作用域；模型能力位不达标的已知旧模型不注册这组工具。

## 语音与截图

- **语音听写**：SenseVoiceSmall INT8 + Silero VAD，独立子进程推理；AudioContext 16kHz 分块直送，段落完成即上屏、段内实时预览；模型文件（约 242MB）首次使用时双源下载并校验 sha256。
- **区域截图**：QQ 式框选（拖拽锁尺寸、✓ 确认、框选亮度正常、完成后选框消失不残留），支持标注、复制、另存、钉屏；快捷键自动避开 QQ/微信的占用组合。

## 安全与隐私（桌面端）

- API Key 经系统安全存储加密落盘；加密不可用时不写明文并明确报错；
- IPC 全通道 sender 校验（主窗口与截图遮罩各走自己的最小桥）；
- 沙箱渲染进程 + 生产 CSP；`file:` 预览/打开有围栏与可执行扩展黑名单（含凭据目录与 UNC 拒绝）；
- 内置浏览器在网络层拦截私网/环回/链路本地地址及 IPv6 映射、6to4、Teredo 等形式，并在每次请求（含重定向与页面脚本发起的请求）上做 DNS 解析门禁，失败即拒绝；
- “始终允许”按工作区分别存储、记录原始审批文案；`workspace-write` 仅围栏文件工具，bash/run_script/Computer Use 仍是当前用户权限，需要真正隔离请用 `HARNESS_SANDBOX=wsl2`；
- 插件与技能仅从本机目录加载、安装包不内置，工作区插件清单默认不信任（设置里可显式信任）。

---

## 已知限制

见 [SELF-CHECK.md](./SELF-CHECK.md) H 节与根目录 [AUDIT-2026-12-14.md](../AUDIT-2026-12-14.md)。要点：面板标签拖出成独立窗格未做；安装包未签名（SmartScreen 可能提示）、无自动更新；Trae/WorkBuddy 登录插件与 PPT Master 技能只从本机目录加载；语音模型首次使用时按需下载（约 242MB）。
