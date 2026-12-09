# v4 步骤④ 交付：逐栏替换第一批 + 空态对标 MiniMax Code

> 按 v4 §5 顺序：tokens + 检查脚本 → primitives → composites → **逐栏替换** → 验收。
> 步骤①②③见 `V4-STEP1/2/3-DELIVERY.md`。本轮以 MiniMax Code 空态截图为视觉参照，
> 只学设计语言（构图、层级、留白），不复制任何品牌资产/logo/文案。

---

## 0. 一句话结论

空态现在和 MiniMax Code 同构：无右侧栏、单一视觉中心、大输入框单行工具栏；
对话态右侧栏改为按需唤出。外加修掉一个让全站字号失效的真 bug（见 §1）。

---

## 1. 根因修复：全站字号从来没有生效过

Tailwind v4 对 `text-[var(--font-size-meta)]` 这类任意值无法从 `var()` 推断类型，
默认按**颜色**解析，于是字号全军覆没、全站继承 body 的 13px——caption/meta/body
看起来一个大小，层级自然立不起来。

- 全量 110 处改为 length: 提示写法（代码字号
  `text-[length:var(--code-font-size)]` 同理，3 处）。
- `scripts/check-design-tokens.mjs` 新增 **R6** 规则：再出现无 `length:` 提示的
  字号任意值直接构建失败。

验证（浏览器实测 computed style）：hero 标题 32px、caption chips 10px、
meta 12px、body 13px，层级恢复。

## 2. 布局：右栏按需唤出

- 空态隐藏右栏（`App.tsx`）：Welcome 独占画布宽度，和参照截图一致。
- 对话态右栏默认关闭，顶栏新增 `PanelRight` 开关；命令面板的
  「打开工作面板 / 打开终端 / 刷新变更面板」会自动打开它。
- 窗口宽 < 1100px 时自动收起右栏，杜绝中间列被挤爆（800px 视口下实测：
  常驻右栏时对话列只剩 ~140px）。

## 3. 空态（Welcome）重排

- emblem：56px 圆角方章（Eye 图标，accent 色）替代原来的小字标行——
  独立产品标记，不抄 Bunny 蓝 blob 吉祥物。
- 主标题升至 32px hero token（新增 `--font-size-hero`），文案仍是自己的
  「描述你要改的东西，我来动手」，不抄参照图字句。
- 输入框：单行工具栏——左 `+`（插入 @ 引用，真实可用）+ 权限模式 pill，
  右 模型选择 + 圆形发送按钮（空输入时灰底禁用、输入后 accent 底）。
  第二行「发送 · Shift+Enter」提示移除，改为输入框下方上下文行右侧的弱提示。
- 上下文行：文件夹图标 + 当前项目名、本地标识；下方能力 chips 改为
  居中单行 pill（窄宽自动换行居中）。
- 最近项目：删除原 CSS 渐变假缩略图卡片（既假又违背「无渐变」规则），
  改为无卡片边框的行式列表（图标 + 名称 + 路径尾名 + 会话数），hover 底色。
- token 同步：`radius.composer` 14→18px、`welcomeMax` 760→820px、
  新增 `fontSize.hero` 32px（均走 token 源 `token-values.mjs` 生成）。

## 4. 逐栏替换（第一批）

- **左栏**：顶部「会话」字标改为 Witness 字标；新增「＋ 新建会话」主行
  （参照图的「新建任务」行）；状态筛选从换行瀑布改为单行横滚不换行；
  删除与「已完成」标签重复的 idle 筛选 chip；分组标题回归常规大小写
  （meta 字号）；底部本地/云端开关接上真实选中状态。
- **顶栏**：窄宽逐级让位（分支 chip <md 隐藏、模型/权限组 <lg 隐藏、
  项目名 truncate 不再竖排挤爆）；0 用量时不渲染空圆环。
- **中栏输入框**：表面色改 `--color-composer`（从画布上浮一层）；
  发送/中断改为圆形图标按钮（运行中为停止方块），与空态输入框同语言；
  「发送 · Shift+Enter」提示窄宽隐藏，不再逐字竖排。
- **用户消息**：气泡宽度上限从 welcome 全宽收窄到 `max-w-xl`。
- **空面板**：L2 `EmptyState` 去掉卡片外壳，改为图标圆章 + 一行弱文字，
  空缺不再像家具（Changes/Files 面板同步受益，经 legacy 别名同一实现）。

## 5. 验证

| 检查 | 结果 |
|---|---|
| 浏览器实测（Vite dev，800×654 CSS px） | ✅ 空态/对话态/右栏打开三态截图正常，console 0 错误 |
| 字号 computed style | ✅ hero 32 / caption 10 / meta 12 / body 13 |
| `check:ui` 新规则 R6 覆盖 | ✅ 全仓旧写法 0 残留（grep 复核） |
| `pnpm build` / `pnpm test` / `pnpm check:ui` | ⚠️ 本轮环境 shell 进程无法 spawn（系统级 pwsh 拒绝访问），未能在会话内重跑；代码已由 Vite 实时转译并在浏览器渲染验证，构建脚本未改动（除 R6 与 token 生成映射），请在本机终端补跑一次确认 |

## 6. 配色修订：纯黑 + 深灰，去蓝（用户反馈）

整条表面梯子由蓝灰改为中性灰，强调色同步去蓝：

| 表面 | 旧（蓝灰） | 新（中性灰） |
|---|---|---|
| base | `#0c0d10` | `#0a0a0a` |
| sidebar（左栏） | `#14161a` | `#111111` 深黑 |
| canvas（中栏） | `#1b1d22` | `#1c1c1c` 深灰 |
| dock | `#23262c` | `#242424` |
| elevated | `#2b2f36` | `#2e2e2e` |
| composer | `#343941` | `#383838` |

- accent `#7c9cbf` → `#c9c9c9` 银灰（发送钮/选中态/运行点不再是蓝色块）；
  light 主题同步去蓝（accent `#3f5f83` → `#3d3d3d`，表面梯子同理中性化）。
- 文字三档同步中性化；success/warning/danger 语义色保留（非底色）。
- 梯子步长验算：深色每步 7/11/8/10/10，浅色 8/8/7/8/10，均 ≥6，
  现有 `tokens.test.ts` 的亮度阶梯断言仍然成立（数值已按新 token 复算）。
- 浏览器实测computed：`--color-sidebar=#111111`、`--color-canvas=#1c1c1c`、
  `--color-accent=#c9c9c9`，空态/对话态截图无蓝色残留，console 0 错误。

## 7. 字体与组件一致性统一（用户反馈）

### 字体

- 字体栈收敛到 token 单一定义：UI = Inter → Noto Sans SC → **Microsoft YaHei** →
  PingFang SC → 系统兜底；代码 = JetBrains Mono → **Cascadia Code/Mono** →
  Consolas → Courier New → ui-monospace。（Windows-first 的确定性兜底，
  不再依赖浏览器默认映射。）
- `globals.css` 的 `.font-code` 只保留字体族，删掉基样式里偷带的
  字号/行高——此前所有 mono 文本被强制 12.5px，与 caption/meta 步打架；
  现在 mono 跟随上下文步（实测：分支名 10px、模型名 12px、工具名 12px），
  真代码块仍显式使用 `--code-font-size`。
- xterm 终端改读 `--code-font-size` / `--code-line-height` token
  （此前写死 12px / 1.5，与代码 token 脱节）。
- 「系统默认」界面字体选项真正生效（此前只是个不存在的字体名）；
  界面字体选项新增 Microsoft YaHei。

### 组件

- 图标按钮统一走 L1 `IconButton`（28px）：侧栏头（搜索/折叠）、侧栏脚设置、
  会话行「···」、顶栏工作面板开关、两个输入框的工具按钮。此前同类按钮
  有 20/24/28/32px 四种尺寸并存。
- 分段开关统一走 L1 `Segmented`：删掉 Settings 与侧栏脚各自的本地副本
  （选中态从 accent-soft 改为 elevated+卡影的原语标准样式，并获得
  radiogroup 键盘导航）；顺手删除 Settings 里无用的一层 Select 包装。
- `check:ui` 新增 R7：禁止 Tailwind 默认字号类（text-xs/sm/base/lg/xl），
  字号只能来自 token 步（全仓当前 0 残留）。

### 验证

- 浏览器实测空态/对话态/设置弹窗三态，console 0 错误；computed 字号与
  字体栈均按上表生效（body 字族含 YaHei 兜底、mono 字族含 Cascadia 兜底）。

## 8. 产品审查轮：左侧导航重排（用户反馈）

以参照图（MiniMax Code 左栏）为骨架重排左侧栏，删假功能、去信息噪音：

- **删除状态筛选 chips**（全部/运行中/等待批准/已完成/失败）：状态已由行内
  状态点表达，筛选条只占纵向空间；文本搜索（放大镜）保留。
- **快捷入口导航列**（图标+标签行）：命令面板（带 ⌘K 提示）、变更、文件、
  终端、预览、设置——全部接真实动作（打开对应工作面板并高亮当前行、
  打开命令面板、打开设置）。参照图中无对应真功能的入口（轻应用/定时/
  远程等）不做假按钮。
- **删除假「云端」开关**：改为工作区身份行 + 真实连接状态
  （本地已连接/连接中/未连接，取自 connection 状态）。
- 分区标题「最近任务」；项目分组加文件夹图标；会话行右侧由仅运行中
  显示计时改为全部显示相对更新时间（刚刚/X分钟前/X小时前/X天前/日期，
  新增 `formatRelative` 及单测）。
- 顶栏删除写死的假分支 chip（`main`），数据源开关文案 Mock/Live → 演示/实时，
  与全中文 UI 统一。
- 模型列表单一真源：顶栏与 Welcome 共用 `MODELS`（含 LongCat-2.5），
  Welcome 按钮显示 label 而非内部 id。
- 中文分区标题去掉无意义的 uppercase+字距（Settings 快捷键头、
  Preview 头、菜单 Label），统一为 meta/medium/secondary。

验证：浏览器实测空态与对话态——点侧栏「终端」右栏打开且该行高亮、
相对时间（刚刚）、底部连接状态、顶栏演示/实时均正确，console 0 错误。
`pnpm build/test/check:ui` 仍待本机终端补跑（会话内 shell 不可用，见 §5）。

## 10. 高对比配色与新 Logo（用户反馈）

参照 MiniMax 左栏截图（白字白图标、浅灰选中胶囊、强明暗对比）调整：

- **对比度**：深色梯子改为 base `#050505` / sidebar `#0d0d0d`（左栏近黑）/
  canvas `#202020`（中栏提亮）/ dock `#282828` / elevated `#323232` /
  composer `#3d3d3d`；实测亮度步长 8/19/8/10/11，左中两栏分界明显。
  文字三档提亮：primary `#ffffff`、secondary `#bcbcbc`、muted `#8f8f8f`；
  accent 提亮为 `#e0e0e0`。浅色同步：primary `#000000`、accent `#262626`、
  左栏 `#d8d8d8` 与画布拉开。
- **侧栏字级**：导航行与会话标题由 body 13px 升至 section 15px + medium，
  图标与标签走 primary 白（此前图标 muted、非激活会话 secondary，偏暗）；
  选中行加 hover 浅灰胶囊底，与参照图一致。
- **新 Logo**（`src/ui/primitives/Logo.tsx`）：镜头光圈标——外环 + 六边形
  开口 + 六片切线扫出的叶片，`currentColor` 单色，随主题取色，无字面量颜色。
  先后两版（菱形瞳孔 → 光圈）均已实测；光圈版去掉 Welcome 的灰色圆盘底衬，
  图标以 44px 裸标呈现。已用在侧栏头字标位、Welcome emblem 与侧栏脚注。

验证：浏览器实测空态/对话态，computed 梯子步长全 ≥6，console 0 错误。

## 11. 协调修正：顶栏/空态/脚注（用户截图反馈）

- **空态顶栏简化**：无对话时只留工作区名与命令面板入口；模型/权限选择器、
  数据源开关、面板开关仅在对话态出现。此前空态同时显示顶栏选择器（显示
  「未选择」）与输入框选择器（deepseek-flash），两套互相矛盾——根源是
  选择状态尚未接入 adapter 协议（见待办），先消除屏幕上的双份显示。
  工作区回退名 `workspace`（英文）改为「当前工作区」。
- **Welcome**：emblem 方章改为圆形柔光底（accent-soft 圆盘 + 白色 Logo），
  去掉边框/阴影的「按钮感」；标题与输入框间距收紧（mb-6）；
  权限 pill 加描边与 chips 同语；输入框边框由 line-strong 改 line（柔和）；
  禁用发送钮改用 active 底（原来与输入框同色、几乎看不见）；上下文行图标
  提亮至 secondary；能力 chips 提亮至 primary、加深描边、高 32→36px。
- **Docked 输入框**同步：边框改 line、禁用发送钮改 active 底（两处输入框一致）。
- **侧栏脚注**：字母头像「L」+白色小点改为 Logo 小标；「本地工作区」与
  连接状态由 caption/muted 升至 meta/secondary，与侧栏其余文字协调
  （绿点保留——它是真实连接状态的语义色）。

验证：浏览器实测空态（顶栏只剩工作区名+CtrlK、圆形 emblem、chips 提亮、
脚注提亮）与对话态（选择器组正常出现），console 0 错误。

待办（根因）：模型/权限选择接入 adapter 协议参数后，Welcome 与顶栏
应共用同一份选择状态；在此之前空态以输入框为准、顶栏不重复显示。

## 12. 设置页重做（用户截图反馈）

原设置页内容被误用菜单的 `max-h-[menu-max-height]`（320px）卡住滚动，
快捷键列表被截断在半行、行距散、控件高度不一。重排后：

- 去掉内层滚动陷阱，弹窗按内容自然高度完整显示（含全部 7 条快捷键）。
- 按 外观（主题/密度）/ 字体（界面/代码）/ 数据（数据源）/ 快捷键 分组，
  分组标题 meta/secondary + 1px 分隔线；每行加 16px muted 图标、标签升至
  body/primary，与全站行语言一致。
- 控件高度统一：Segmented（sm，总高 30px）与 Select（h-7）对齐；
  标题行加 Logo + section 字号。
- 快捷键 kbd 芯片文字由 muted 提亮至 secondary。

验证：浏览器实测设置弹窗完整渲染（四组 + 全部快捷键可见），console 0 错误。

## 13. 输入框对齐参照图 + 第一批 Bug 修复（用户反馈）

输入框（Welcome 与 docked 两处同步）：

- 圆角 token 18→22px；模型名改无衬线 medium 主色 + `default` 弱化后缀
  （顶栏模型触发器同步去 mono），与参照图的模型显示一致；输入区增高（min-h-16）。
- 参照图中的麦克风（语音输入）与文件夹选择器未加：本应用无 ASR/选夹后端，
  不做假按钮；`+` 插入 @ 引用、权限 pill 均为真实本地状态。

Bug 修复（逐个排查）：

1. **最近项目行点击无效**：点击把文本经 App 的 draft 状态写给尚未挂载的
   docked 输入框，Welcome 输入框毫无反应；且该 draft 会在首条消息发出、输入框
   挂载时突然覆盖用户输入。改为直接填入 Welcome 自身的 textarea 并聚焦，
   删除整条 draft/pendingText 链路（App/Conversation/Composer）。
2. **顶栏选模型误设连接状态**：模型菜单 onSelect 派发 `set_connection: open`，
   点模型等于强行改连接状态。改为无操作（本地状态待协议参数，见 §11），
   并移除随之无用的 dispatch 订阅。
3. **SessionRow 计时串台**：运行计时用全局 runStartedAt，本会话之外的运行中
   行也会显示该计时。改为仅当前激活会话显示计时，其余显示相对更新时间。
4. **侧栏搜索关不掉过滤**：关闭搜索框不清空 query，列表仍在过滤。
   关闭时清空。
5. TopBar 未用的 dispatch 解构删除。

验证：浏览器实测空态输入框（圆角/模型标签/高度）与对话态，console 0 错误；
最近项目修复经代码路径核对（浏览器 real 模式无会话数据、行不出现，未能实机点击）。

功能路线（后续逐个完善，非本轮）：模型/权限选择接入 adapter 协议；
@ 引用由固定文件清单改走真实文件搜索；会话历史回放/跨进程会话列表；
Preview 真实加载（dev server 探测）；打包分发。

## 14. 按钮审计与项目完善清单（用户反馈）

逐个按钮核查后修复：

- **侧栏收起后无展开入口**（只能 ⌘\）：顶栏左侧新增展开钮（收起时才出现）。
- **Electron 窗口缺系统按钮**：无边框窗口未配标题栏覆盖层，Windows 下没有
  最小化/最大化/关闭钮；加 `titleBarOverlay`（44px 对齐列头），渲染层在
  Electron 下给顶栏右簇与右栏头预留 144px 系统按钮区（需真机复核，见清单 P0-6）。
- **输入框回形针无动作**：接隐藏 file input（多选 → 附件列表），与拖拽附件共用 addPaths。
- **右栏页签英文**（Changes/Files/Terminal/Preview）：改中文 变更/文件/终端/预览。
- **Files 叶子行点击无反应**：跳转变更面板；行 hover 的一次性 color-mix 改 token hover。
- **StatusBar 空闲消失**导致三栏脚不对齐：改常驻 32px 脚栏（空闲显示连接状态）。
- Preview 假页面渐变改纯色 token 块；侧栏搜索关闭清空 query。

浏览器实测：收起→展开（顶栏展开钮出现且可点恢复）、回形针文件 input 已挂载、
页签中文与脚栏常驻均正常，console 0 错误。
全量待办（P0 协议级功能闭环 / P1 体验 / P2 工程发布）已单列到
`COMPLETION-CHECKLIST.md`，按序逐项推进。

## 15. 对话页纵向节奏收紧（用户截图反馈）

留白叠加源逐层收紧（token 级别，非逐处魔法数字）：

- 节点间距 token `--gap-block` 16→12px（comfortable）；块内边距
  `--block-pad-y/x` 14/16→12/14；滚动容器上下内边距 py-5→py-4。
- ToolCallRow 自带 `my-2`、ReasoningBlock `my-1` 归零（间距统一由 gap 管）；
  CodeBlock 外边距 my-3→my-2、代码区 py-3→py-2.5；Markdown 标题 mt-4→mt-3。
- 消息下方常驻的操作行改 20px 高（复制钮 h-5 w-5）、与消息块间距 gap-1→0.5；
  docked 输入框外距 pt-1/pb-3 → pt-2/pb-2。

验证：浏览器实测对话态（computed gap 12px、pad 12/14），console 0 错误。

## 16. 对话页改版（参照 MiniMax 对话页）+ 历史会话接通

视觉（中间对话区）：

- 助手消息去卡片：裸文本（section 15px、leading relaxed、max-w-3xl），
  代码块保留为内嵌面板；用户消息保留 elevated 块（与助手形成层次差）。
  标题级别同步上移（welcome/section/body）。
- 工具行去卡片化：单行摘要（chevron·状态点·工具图标·工具名·参数预览·耗时），
  展开后以左竖线详情块显示参数/输出（与展开的思考块同语言）。
- 思考行：加 Brain 图标，标签升至 meta/secondary。
- 消息下方动作行加时间戳（M/D HH:MM，常显；复制等图标仍 hover 浮现）。
- 回到底部药丸改圆形图标钮（与参照图的圆形 ↑ 钮同语言）。
- 提示词历史：输入框 ↑/↓ 回忆（光标在首位或已导航时拦截，不劫持正常移动），
  历史持久化 localStorage，两处输入框共用（已以真实按键实测：发送后 ↑ 找回）。
  docked 输入框占位提示改为「描述任务，按 ↑ 调出历史记录」
  （参照图的语音按钮未加：无 ASR 后端，不做假按钮）。

Real 模式断裂修复（顺带挖出）：

- **用户消息不回显**：RealAdapter 发送时不发本地用户节点、服务端 turn_start
  的 prompt 又被映射丢弃——real 模式下自己发的消息看不到气泡。改为发送时
  本地回显（与 MockAdapter 同格式），turn_start 仍只轮转消息 id。
- **最近任务看不到**：根因两层——服务端 `session/list` 只返回本进程 live 会话，
  前端握手又从不调用它。服务端改为合并 `Session.listDetailed` 的持久化会话
  （live 去重优先）；前端握手时拉列表渲染侧栏。
- **续接回放**：服务端 resume 时按 `deriveMessages()` 回放
  （user_message → 前端新增映射；reasoning/text/tool_start/tool_end 配对，
  含压缩摘要与回滚后的投影）；前端选其他会话时清节点并请求 resume，
  回放更新在响应返回前到达即可见。新增 server e2e：
  新进程下列表含持久化会话、resume 回放含用户与助手内容。
- 工具行时长为 0 时显示「已完成」而非假的 0.0s（回放无真实耗时）。

验证：浏览器实测空态/对话态视觉、↑ 历史（真实按键）、console 0 错误；
server 与 Electron 真机回归待跑（见清单 P0-3/P0-6）。

## 17. 左下角用户信息（本地，无登录）

侧栏脚改为用户信息行：首字头像圆 + 显示名（meta/medium/primary）+
「本地工作区」副行（caption/muted），点击打开设置；右侧保留连接状态。
显示名优先级：设置里可改的本地昵称（localStorage）> Windows 系统用户名
（Electron 主进程 `os.userInfo()` → preload `userInfo()` → 侧栏拉取）>「本地用户」。
设置新增「本地用户 · 显示名称」输入行，改动经自定义事件实时同步脚注。

验证：浏览器实测默认回退（本地用户）与改名同步（测试用户/头像字）均正确，console 0 错误；
Electron 下系统用户名待真机确认（清单 P0-6 回归项）。

## 18. 代码区语法着色（用户反馈）

代码块此前是单色次级灰（注释声称的「低饱和限定色」从未实现）。现新增:

- token 色板 `--code-keyword/string/number/comment/fn`（暗/亮两套，
  低饱和：黛红/鼠尾草绿/ muted 琥珀/钢蓝/中灰斜体注释），进主题对象与生成脚本；
- `lib/highlight.ts` 轻量扫描器（注释/字符串/数字/关键字/调用五类，
  支持跨行块注释与模板字符串、Python/shell 的 # 注释按语言启用、
  转义引号不误断），零新增依赖；`highlight.test.ts` 覆盖分类与逐行重构一致性；
- CodeBlock 按段着色，行号/换行开关/复制行为不变；diff 视图保持原样
  （增删底色已有语义，不叠加语法色）。

验证：浏览器实测代码块五色生效（computed 变量核对），console 0 错误；
单测新增 4 例（总数以本机 `pnpm test` 为准）。

## 19. 模型列表下拉 + 选择真实生效（用户反馈）

- 模型名点击从「静默循环切换」改为真下拉列表；权限 pill 同步改为下拉
  （此前两者都是无声循环/假状态）。两处触发器共用 `ModelMenuButton` /
  `PermissionMenuButton`，模型与权限清单收敛到 `lib/models.ts` 单一真源。
- 选择状态入 store（`modelId`/`permissionId`，持久化进 prefs），Welcome 与
  顶栏显示同一份；RealAdapter 发送 prompt 时透传两者，服务端
  `LiveSession.setModel/setPermission` 在 prompt 入口即时切换
  （`summary()` 新增 permissionMode 供列表回显）；新增 server e2e 断言生效。
- 顶栏模型菜单里此前误派发 `set_connection` 的副作用已在上轮移除，
  本轮 onSelect 真正落状态。

验证：浏览器实测下拉打开（三个模型含提示文案）→ 选 LongCat-2.5 → 按钮标签
即时更新、权限 pill 同样为下拉，console 0 错误；服务端生效待本机 test + 真机确认。

## 20. @ 引用接真实文件搜索（P0-2 主体）

- 服务端新增 `witness/files/search`：工作区内扫描（跳过
  node_modules/.git/dist 等忽略目录、点文件与符号链接，上限 2 万条目），
  按「文件名命中优先 + 路径长度」排序，返回相对路径 + file/folder，
  新增 `server/file-search.ts` 与单测、e2e 一条断言。
- 前端 MentionMenu 改为异步防抖搜索（120ms），结果带类型图标；
  `searchFiles` 进 AdapterCommands 接口，Mock 与 Real 各自实现真实数据源
  （Mock 用演示清单同接口过滤），Composer 删除硬编码 MOCK_FILES。
- 仍待办：Electron 真实文件路径（preload `webUtils.getPathForFile`）、
  Welcome 输入框的 @ 菜单。

验证：浏览器实测 @reducer 出搜索结果行；服务端待本机 test 确认新用例。

## 20. 模型列表下拉、推理强度与一键配置（用户反馈）

- 模型名点击改为真下拉列表（此前是静默循环切换）：按服务商分组展示
  全部预置模型，当前项打勾；菜单底部新增推理强度四档（低/中/高/极高）
  分段开关（参照图样式），权限 pill 同步由循环改为下拉。
- 选择状态统一进 store（modelId/providerId/permissionId/reasoningId/
  providerBaseURL，持久化 prefs）：Welcome 与顶栏共用同一份，选模型自动
  同步其服务商。RealAdapter 每轮 prompt 透传 model/provider/permission/
  reasoningEffort/apiKey/baseURL。
- 服务端：`switchProvider`/`applyProfile` 复用切换语义（跨服务商不带旧 key），
  新增 OpenAI/OpenRouter/硅基流动/Ollama 四个 provider 注册与模型目录
  （Ollama 免 key 已在 requireApiKey 放行）；非 DeepSeek 服务商的「极高」
  钳制为 high；`summary()` 增加 permissionMode/reasoningEffort 供回显断言。
- 设置新增「模型服务」一键配置：服务商/模型预置下拉、自定义模型 ID、
  Base URL、API Key（密码框，仅存本机 localStorage、按服务商分键），
  点「应用」一次落库并提示下一轮生效。自定义端点走 applyProfile 校验，
  不继承当前服务商的 key。

验证：浏览器实测菜单向上弹出、分组与推理强度区可见、选 LongCat 后标签更新；
设置页模型服务区完整渲染。服务端生效以本机 e2e + 真机为准。

## 21. 下一步（步骤④续）

- 右栏各面板内容层继续下沉样式：Changes 文件行、Files 树、Terminal 头、
  Preview 内部组件统一到 L1/L2（本轮只动了空态）。
- 对话流：ReasoningBlock / ApprovalCard / ErrorCard 已是 Panel 语言，
  逐栏核对 padding 与 hover 显隐在真窗口 1440px 下的观感。
- 步骤⑤栅格取色验收不变：`x=100/800/1400` 三栏异色、
  `y=100/400/800` 栏内同色、25% 缩放眯眼 ≥3 层、8 处按钮同一身份。
  注意：右栏默认关时只有左/中两栏在场，取色验收应在右栏打开态执行。
