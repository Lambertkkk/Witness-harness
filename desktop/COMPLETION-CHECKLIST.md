# Witness Desktop 项目完善清单

> 2026-12-09 产品审查轮制定。状态口径：`[ ]` 未做 / `[~]` 部分完成 / `[x]` 已完成并实测。
> 每完成一项在本文件勾选，并用对应验收方式复测（构建/测试/浏览器截图/Electron 真机）。

## A. 本轮已修复（按钮与界面）

- [x] 侧栏收起后无展开入口 → 顶栏左侧新增展开钮（与 ⌘\ 快捷键并存），浏览器实测收起/展开
- [x] Electron 无边框窗口缺系统按钮 → `titleBarOverlay`（44px 高与列头对齐），渲染层在 Electron 下给顶栏右簇与右栏头预留 144px（`pr-36`）
- [x] 输入框回形针按钮无动作 → 接真实文件选择（隐藏 file input，多选，选后进附件列表；拖拽共用 addPaths）
- [x] 右栏页签英文 Changes/Files/Terminal/Preview → 改中文 变更/文件/终端/预览（与侧栏导航一致）
- [x] 文件面板叶子行点击无反应 → 跳转变更面板；行 hover 的一次性 color-mix 改 token hover
- [x] Preview 假页面渐变块 → 纯色 token 块（仍是未连接骨架，真实加载见 P0-5）
- [x] StatusBar 空闲时消失导致三栏脚不对齐 → 常驻 32px 脚栏，空闲显示连接状态
- [x] 侧栏搜索关闭不清空过滤 → 关闭时清空 query
- [x] 左下角改本地用户信息（无登录）：头像首字 + 显示名 + 本地工作区，右侧保留连接状态；
  显示名默认取 Windows 系统用户名（Electron 主进程 `os.userInfo()` 经 preload 暴露），
  可在设置「本地用户 · 显示名称」里改，存 localStorage 并实时同步脚注；点击该区域打开设置

已实测可用（本轮或前几轮浏览器验证）：新建会话、搜索会话、项目分组折叠、
会话选择/置顶/归档（reducer 路径已确认）、快捷导航六项、命令面板
（Esc/遮罩关闭均来自 Radix）、设置弹窗（主题/密度/字体/数据源均生效）、
模型/权限下拉（仅本地状态，见 P0-1）、主题切换、发送/中断、@ 菜单选文件
（固定清单，见 P0-2）、/ 菜单填充、审批三按钮（mock 流程）、工具行展开、
回到底部、右栏页签切换、终端面板（mock 数据）、演示/实时切换。

## P0 — 功能闭环（缺这些不算完整产品，按序做）

- [~] **P0-1 模型/权限选择真实生效 + 一键配置**：已接通——选择入 store 单一真源（持久化 prefs），
  Welcome 与顶栏共用下拉菜单；模型菜单按服务商分组（含推理强度四档低/中/高/极高）；
  每次 prompt 透传 model/provider/permission/reasoningEffort/apiKey/baseURL，服务端
  `applyModelSelection` 即时切换（复用 switchProvider/applyProfile，非 deepseek 的
  极高档钳制为 high）；服务端 PROVIDERS 已扩 OpenAI/OpenRouter/硅基流动/Ollama
  （与 ENDPOINT_PRESETS 对齐，Ollama 免 key）；设置「模型服务」可一键配置
  服务商/模型/自定义模型 ID/Base URL/API Key（key 仅存本机 localStorage，按服务商分键）。
  待办：Electron 真机确认切换后回答模型确已变化（mock 不校验模型）；
  自定义模型 ID 在菜单中无展示位时靠设置回填。
- [~] **P0-2 @ 引用真实文件搜索**：服务端 `witness/files/search` 已实现
  （工作区内扫描、跳过忽略目录与符号链接、按匹配度排序）+ 单测与 e2e；
  前端 MentionMenu 改异步防抖搜索，MockAdapter 保留演示清单的同接口实现，
  `MOCK_FILES` 已从 Composer 删除。待办：preload 暴露 `webUtils.getPathForFile`
  取 Electron 真实路径（当前靠已弃用的 File.path 或仅文件名，真实环境会丢路径）；
  Welcome 输入框的 @ 尚无菜单（仅文本）。
- [~] **P0-3 会话历史回放与跨进程列表**：服务端 `session/list` 已合并持久化会话
  （Session.listDetailed，去重 live 优先）；`session/resume` 时按 deriveMessages
  回放 user_message/reasoning/text/tool 更新；前端握手拉列表渲染侧栏，选会话时
  清节点并 resume。新增 server e2e 覆盖（列表合并 + 回放内容断言）。
  待办：Electron 真机重启回归（历史会话可见、点开完整、续写进同一会话文件）；
  回放时长/超长会话分页未做。
- [ ] **P0-4 / 命令真实执行**：先定义命令集（客户端命令如 /clear、/new 与发往 harness 的命令分工），
  SlashMenu 选择后真执行而非仅填文本；server 侧命令分发或前端拦截实现。
  验收：每个菜单命令有可观察效果。
- [ ] **P0-5 Preview 真实加载**：探测工作区 dev server（package.json 脚本端口或用户填 URL），
  WorkPanel 把真实 url 传入 PreviewPanel 的 iframe 分支；未连接时只显示诚实空态（无假页面时保留骨架也须标注清楚）。
  验收：启动一个 vite 项目后预览可见真实页面，刷新按钮有效。
- [ ] **P0-6 Electron 真机回归**：`pnpm dev:electron` 验证标题栏覆盖按钮
  （min/max/close 可点、不压顶栏右簇）、拖拽区、1440×900 与最小窗口 1000×640、
  侧栏收起/展开、终端真 PTY 输入回显、审批真闭环（含 harness 真命令）。
- [ ] **P0-7 附件发送闭环**：附件（路径/内容）送达 harness 上下文的方式定版
  （harness 侧读取路径还是前端读内容截断注入），Welcome 与 docked 输入框共用
  同一个 Composer 组件（当前两套实现，附件/模型/权限行为不一致，须合并）。

## P1 — 体验完善

- [ ] **P1-1 审批策略完整化**：始终允许的作用域与持久化（会话级已派发、
  规则落盘与撤销入口）；审批重校验（sessionId/turnId 与当前回合一致才生效）。
- [ ] **P1-2 Files 面板接真实文件树**：server 提供工作区树（git ls-files/忽略规则），
  不再只从变更路径反推；叶子点击打开文件预览或定位变更。
- [ ] **P1-3 Diff 逐 hunk 批注回注**（计划中的 M1 剩余项）：批注以 chip 形式注入下一轮 prompt。
- [ ] **P1-4 顶栏真实工作区信息**：git 分支、cwd 选择器（选择后pjax刷新会话列表与终端 cwd）。
- [ ] **P1-5 断连与重连**：RealAdapter 断线指数退避重连 + 状态文案（正在连接/已断开/重试中）；
  StatusBar 已显示连接状态，重连逻辑待补。
- [ ] **P1-6 终端完善**：shell 选择（PowerShell/pwsh/cmd 可配）、字体跟随代码字体设置、
  resize 在真实窗口拖动下不花屏、退出清理已做（taskkill 树）需真机复测。
- [ ] **P1-7 会话搜索增强**：按内容搜索标题外增加消息全文检索（server 索引）与高亮。
- [ ] **P1-8 演示模式隔离**：Mock/Live 开关在正式包里收进开发者设置（或移除），
  避免终端用户看到演示数据源概念。

## P2 — 工程与发布

- [ ] **P2-1 打包分发**：electron-builder（Windows NSIS 安装包）、应用图标（由 Logo 导出 .ico/.png）、
  `app.isPackaged` 时走 dist 的路径已就绪需打包后真机验证；自动更新后置。
- [ ] **P2-2 代码分割**：主 chunk 765kB（xterm 330kB 已懒加载）；画廊/设置进路由懒加载，
  消除 >500kB 警告或显式接受并记录。
- [ ] **P2-3 一键验证脚本**：`pnpm verify` = tokens 生成一致性检查 + build + test + check:ui，
  避免再出现三条命令拼写的低级错误；CI（可选）。
- [ ] **P2-4 测试补强**：当前 27 个单测只覆盖 tokens/markdown/reducer/format。
  补：store/adapter 状态机、Composer 交互（@ 菜单/发送/附件）、
  设置弹窗派发、Electron 冒烟（启动/发送/审批/终端各一条主路径）。
- [ ] **P2-5 无障碍审计**：焦点顺序、模态焦点陷阱（Radix 已提供需复核）、
  小字 muted 在深灰底上的对比度复测、减少动效时各动画生效。
- [ ] **P2-6 字体打包决策**：Inter/JetBrains Mono 目前靠系统已装字体 + YaHei/Cascadia 兜底；
  若要跨机一致外观，自托管 woff2（子集化）进包。
- [ ] **P2-7 历史残留清理**：`src/ui/.tokens.build.mjs`、`src/styles/tokens.v2.proposal.css`
  为未被引用的历史文件（仍含旧蓝色值），删除或归档；Logo 非默认变体在定版后从组件中删除（保留在 /__logo 记录页与否二选一时一并处理）。
- [ ] **P2-8 三轴矩阵截图回归**：暗/浅 × 紧凑/舒适 × 空态/对话/审批/终端，
  关键状态各留一张基线图（/​__ui 画廊已覆盖组件级，再补页面级）。

## 明确不做（当前阶段）

- 假的插件市场/定时/远程入口（无后端不做假按钮；要做需先设计 harness 插件协议，单独需求）
- 语音输入（无 ASR 后端；接入后才加麦克风按钮）
- 云端同步开关（无云端服务时不显示）
- 品牌复制（Bunny 名/logo/文案一律不抄，只学设计语言）
