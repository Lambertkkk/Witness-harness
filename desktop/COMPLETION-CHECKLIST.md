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
  `MOCK_FILES` 已从 Composer 删除。附件真实路径也已接通：preload 暴露
  `webUtils.getPathForFile`（旧桥接回退 File.path/文件名）；Welcome 输入框已接同款 @ 菜单。
  待办仅剩 Electron 真机点选路径核对。
- [~] **P0-3 会话历史回放与跨进程列表**：服务端 `session/list` 已合并持久化会话
  （Session.listDetailed，去重 live 优先）；`session/resume` 时按 deriveMessages
  回放 user_message/reasoning/text/tool 更新；前端握手拉列表渲染侧栏，选会话时
  清节点并 resume。新增 server e2e 覆盖（列表合并 + 回放内容断言）。
  待办：Electron 真机重启回归（历史会话可见、点开完整、续写进同一会话文件）；
  超长会话已加尾窗上限：服务端默认只回放最近 300 条（`limit` 可调 1..1000），
  超出时发 notice 提示仍有完整历史在会话文件；前端 notice 节点已渲染。
  待办仅剩 Electron 真机重启回归。
- [~] **P0-4 / 命令真实执行**：已接通四条客户端命令——/clear 清屏（ui/clear_nodes）、
  /diff 刷新并打开变更面板、/terminal 打开终端、/settings 打开设置，均为真实动作且已浏览器实测。
  /compact、/undo、/model 已从菜单摘掉（无对应 RPC 就不假装），待服务端命令 RPC 后再加回。
- [~] **P0-5 Preview 真实加载（端口探测版）**：自动探测常见 dev 端口（5173/5174/3000/4173/3001/
  8080/5175/4000/5000/8000，no-cors 探活）并用 iframe 嵌入，头部带地址与刷新按钮；
  头部地址栏可手动填地址/裸端口回车应用并记住（localStorage），点「自动」恢复探测。
  待办：按工作区 package.json 脚本/dev 配置精确探测。
- [ ] **P0-6 Electron 真机回归**：`pnpm dev:electron` 验证标题栏覆盖按钮
  （min/max/close 可点、不压顶栏右簇）、拖拽区、1440×900 与最小窗口 1000×640、
  侧栏收起/展开、终端真 PTY 输入回显、审批真闭环（含 harness 真命令）。
- [~] **P0-7 附件发送闭环**：已完成——回形针接真实文件选择（隐藏 input，多选），
  Electron 下经 preload `webUtils.getPathForFile` 取真实路径（旧桥接回退 File.path/文件名）；
  附件以路径清单随 prompt 发往服务端（`附加上下文` 后缀），拖拽与选择共用 addPaths。
  Welcome 输入框已接同款附件（回形针/拖放/chips/@ 入附件，发送携带路径）；
  附件逻辑已抽共享 `composer/attachments.ts` + `AttachmentChips` 供两个输入框共用
  （布局仍两套：欢迎页英雄式与对话坞式，属有意区分）。

## P1 — 体验完善

- [~] **P1-1 审批策略完整化**：已落盘——「始终允许」按工具+命令族记忆
  （`.harness/approval-rules.json`，跨会话生效，自动放行并留 notice），
  设置「审批规则」区可查看/撤销；过期/已取消回合的审批由 pending 表存在性校验。
  turnId 绑定已接通：loop 把当前回合 id 透传 askApproval，pending 记录并随请求下发，
  回合已翻页的过期决策在 resolveApproval 处拒绝。
- [~] **P1-2 Files 面板接真实文件树**：已接通——服务端 `witness/files/list` 全量扫描，
  前端优先用它建树、失败回退变更路径；叶子文件点击仅在该文件有变更时跳变更面板。
  待办：文件内容预览、按需懒加载大仓目录。
- [x] **P1-3 Diff 逐 hunk 批注回注**：文件级与行级都已接通——DiffView 行悬停「+」
  定位到该行（新文件行号），变更面板加/删批注，下一轮发送时以
  「path:L行号 批注」格式注入并自动清空（浏览器实测：行按钮→占位变行号→列表带 L18 前缀）。
- [~] **P1-4 顶栏真实工作区信息**：git 分支已接真（服务端 `witness/git/branch`，非仓库不渲染）；
  cwd 可点开原生目录选择器（Electron，`app:pick-directory`）并以新工作区新建会话
  （服务端 `session/new` 接受 cwd 参数），浏览器下保持纯文本。
- [~] **P1-5 断连与重连**：握手失败有界退避 + 服务端退出（onExit）已接线自动重握手
  （pending 请求即时结算、次数封顶）；运行中回合在服务端退出后不恢复，靠列表+resume 手动续接。
- [~] **P1-6 终端完善**：字体跟随代码字体设置；shell 可选（自动/PowerShell 7/PowerShell/CMD，
  服务端白名单校验、切换即重开 PTY）；真窗拖动 resize 待真机复测（退出清理 taskkill 树已做）。
- [~] **P1-7 会话搜索增强**：已接通——服务端 `witness/sessions/search` 扫持久化日志的
  用户/助手文本并返回片段，侧栏搜索防抖合并结果（新会话入列表、已有会话补片段展示），
  行内片段 muted 小字显示。待办：命中词高亮、搜索结果排序权重。
- [~] **P1-8 演示模式隔离**：已按用户要求反转——实时/演示切换钮常驻顶栏（打包版同样可见），
  设置「数据」区亦常驻；默认实时，真实优先，演示随时可切回。连接失败时顶部红色横幅
  显示服务端报错（主进程回传 server stderr）并提供「切到演示模式 / 重新连接」。
- [~] **P1-9 插件与 MCP 面板**：侧栏新增「插件」「MCP」入口（右栏页签同步，/plugins、/mcp 可达）。
  MCP：服务端 `witness/mcp/list` 读真实 `.harness/mcp.json`（与 CLI 同一份配置），
  面板展示命令与 env 键名（不回传值）；「检测连接」经 McpClient 实连探测并回 connected/工具数。
  插件：服务端 `witness/plugins/list` 扫 `.harness/plugins/<dir>/plugin.json` 与
  `~/.witness/plugins/`（工作区同名优先），面板只展示清单——运行时加载协议未接入前
  不做启停开关。待办：MCP 工具进入桌面会话执行面、插件加载协议、Electron 真机各点一次。

## P2 — 工程与发布

- [~] **P2-1 打包分发**：配置已落地待本机执行——`electron-builder.yml`（NSIS）、
  `scripts/make-icon.mjs` 生成 `build/icon.ico`、`scripts/stage-server.mjs` 把 harness 的
  dist+生产依赖 staged 到 `build/server/`（extraResources），main 在 packaged 时从
  resourcesPath 拉起服务端；`pnpm run dist:win` 一键打包，细节见 `PACKAGING.md`。
  待办：本机 pnpm install 后跑 icon/dist:win 并真机验证安装包；自动更新后置。
  冒烟修正：资源路径改 `base:"./"`、服务端改 esbuild 单文件打包（staging 首选）、
  打包会话目录固定 `<userData>/sessions`（`HARNESS_SESSIONS_DIR` 可覆盖指向开发仓历史）、
  服务端退出有界自动重启、左右栏列头可拖拽。
- [~] **P2-2 代码分割**：画廊与设置弹窗已懒加载（React.lazy），xterm 原本即动态引入；
  主 chunk 仍 >500kB（应用本体 + 框架），警告显式接受中（build 输出会提示）。
- [x] **P2-3 一键验证脚本**：`pnpm verify`（build + test + check:ui 串联）已加进桌面端 package.json。
- [~] **P2-4 测试补强**：已补 reducer 模型/权限/清节点用例、高亮/文件搜索/格式化共 6 个新文件级用例
  （桌面 34、整仓 445 左右，实际以本机 test 为准）；Composer 交互与 Electron 冒烟待补。
- [ ] **P2-5 无障碍审计**：焦点顺序、模态焦点陷阱（Radix 已提供需复核）、
  小字 muted 在深灰底上的对比度复测、减少动效时各动画生效。
- [ ] **P2-6 字体打包决策**：Inter/JetBrains Mono 目前靠系统已装字体 + YaHei/Cascadia 兜底；
  若要跨机一致外观，自托管 woff2（子集化）进包。
- [ ] **P2-7 历史残留清理**：`src/ui/.tokens.build.mjs`、`src/styles/tokens.v2.proposal.css`
  为未被引用的历史文件（仍含旧蓝色值），删除或归档；Logo 非默认变体在定版后从组件中删除（保留在 /__logo 记录页与否二选一时一并处理）。
- [ ] **P2-8 三轴矩阵截图回归**：暗/浅 × 紧凑/舒适 × 空态/对话/审批/终端，
  关键状态各留一张基线图（/​__ui 画廊已覆盖组件级，再补页面级）。

## 明确不做（当前阶段）

- 假的插件市场/定时/远程入口（无后端不做假按钮）。注：插件/MCP 面板已按
  「真实发现」口径落地（见 P1-9），市场与启停开关仍依赖未来的运行时加载协议。
- 语音输入（无 ASR 后端；接入后才加麦克风按钮）
- 云端同步开关（无云端服务时不显示）
- 品牌复制（Bunny 名/logo/文案一律不抄，只学设计语言）
