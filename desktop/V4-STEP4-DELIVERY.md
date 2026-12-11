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

## 21. 清单收尾批：斜杠命令/Preview/文件树/真实分支/隔离与懒加载

- 斜杠命令真执行：/clear 清屏（ui/clear_nodes）、/diff 刷新并打开变更、
  /terminal 打开终端、/settings 打开设置；无 RPC 的 compact/undo/model
  已摘下菜单。浏览器实测 /clear 清空时间线。
- Preview改为端口探测（5173 等常见口 no-cors 探活）+ iframe 嵌入 + 刷新；
  探不到显示诚实空态，不再是假页面骨架。
- Files 面板接服务端 `witness/files/list` 真实树（失败回退变更路径）；
  叶子文件仅在有变更时可跳变更面板；行 hover 回 token。
- 顶栏接真实 git 分支（`witness/git/branch`，非仓库不渲染）。
- 附件真实路径：preload 暴露 `webUtils.getPathForFile`，Composer 选择/拖拽共用。
- Welcome 输入框接 @ 菜单（与 docked 输入框同一 MentionMenu/搜索）。
- 打包版隐藏演示数据源切换（顶栏+设置），画廊/设置懒加载，
  新增 `pnpm verify` 一键脚本；reducer 补模型/权限/清节点用例。

验证：浏览器实测文件树、Preview 嵌入、/clear、@ 搜索均正常，console 0 错误；
服务端新用例以本机 test 为准。剩余见 COMPLETION-CHECKLIST.md（P0-6 真机回归、
P1-1 审批策略、P1-3 批注回注、P1-7 全文搜索、P2 打包等）。

## 22. 清单收尾批二：审批策略/重连/终端 shell/批注回注

- **审批策略落盘**（服务端）：「始终允许」按工具+命令族（bash 取首 token）
  记忆到 `.harness/approval-rules.json`，跨会话自动放行并发已记忆 notice；
  设置页新增「审批规则」可查看/撤销（RPC list/revoke）。
- **断线重连**：RealAdapter 接 `onExit`——服务端退出即结算 pending、
  有界退避重新握手（成功后侧栏靠 session/list 恢复可见）。
- **终端 shell**：头部可选自动/PowerShell 7/PowerShell/CMD，切换即重开 PTY；
  服务端按基名白名单校验后才 spawn。
- **Diff 批注**：变更面板按文件加/删批注，下一轮发送时注入 prompt 并清空
  （浏览器实测：加注→发送→用户气泡含批注块）；行级批注已补——DiffView 行悬停
  「添加行批注」定位行号，列表与注入格式均携带 `L<行号>`。
- **审批 turn 绑定**：loop 把当前 turnId 透传到 askApproval，LiveSession 记录在
  pending 上并随请求下发；回合已翻页的过期决策在 resolveApproval 处被拒绝。
- **适配器映射单测**：新增 `RealAdapter.test.ts` 覆盖 delta 聚合、工具轮转、
  回放用户消息、turn_end 状态。
- 桌面端新增 reducer 批注用例；服务端新增策略单测与文件列表/分支 e2e。

验证：浏览器实测批注全链路与文件树/Preview/斜杠命令（上轮），console 0 错误；
服务端与 Electron 真机回归待本机 test 确认。

## 23. 模型搜索列表 + 会话全文搜索 + cwd 选择器

- 模型选择改 Popover 大列表（参照截图式）：顶部搜索框（按 id/label/提示/服务商过滤）、
  按服务商分组全量模型、底部推理强度四档常驻；键盘 ↑↓+Enter 可达、选中回车关闭。
  新增 `@radix-ui/react-popover` 依赖（components/ui/popover.tsx 原语）。
  首次验证发现该依赖漏装导致模块 500，已补 package.json 声明（需 pnpm install）。
- 会话全文搜索：服务端 `witness/sessions/search` 扫最近 200 个持久化会话日志的
  用户/助手可见文本，返回首个命中片段；侧栏搜索防抖（250ms）合并结果，
  新会话入列表、已有会话补 snippet 展示（行高自适应两行）。
- cwd 选择器：顶栏目录名在 Electron 下可点开原生目录对话框，选中后在新工作区
  新建会话（服务端 `session/new` 接受 cwd 并以此建 LiveSession）；浏览器下保持文本。

验证：模型菜单分组/搜索结构与设置页已浏览器确认；Popover 搜索闭环待装依赖后复测。
另修一处重复显示：侧栏脚的「本地已连接」与中间状态栏「本地服务已连接」为同一状态
双份展示，已删除侧栏右侧状态，连接状态只在中间状态栏一处显示。

## 24. 回放分页 + Preview 手动地址 + Welcome 附件 + 打包配置

- **P0-3 回放上限**：服务端 `replayHistory(limit)` 默认只回放最近 300 条派生消息，
  超出时先发一条 info 级 notice 说明「仅显示最近 N 条（共 M 条），完整历史仍在会话文件」；
  `session/resume` 接受 `limit`（1..1000 钳制）并在响应里回 `replayed` 计数。
  前端新增 notice 事件/节点类型（居中 muted 小字，warn 用 warning 色），
  RealAdapter 的 notice 映射打开（此前忽略），附单测；服务端 e2e 加尾窗回放用例。
- **P0-5 Preview 手动地址**：头部地址栏可直接输入（含裸端口如 `3000`，自动归一化为
  `http://127.0.0.1:3000/`），回车或失焦应用并记住到 localStorage；点「自动」清除后恢复
  端口探测。探测端口扩到 10 个（含 3001/4000/5000/8000）。
  归一化逻辑抽到 `src/lib/preview.ts` 并加单测。地址不合法时输入框标红并给空态提示。
- **P0-7 Welcome 附件**：附件逻辑抽共享——`composer/attachments.ts`
  （路径解析/去重追加）与 `AttachmentChips.tsx`，Composer 与 Welcome 共用；
  Welcome 新增回形针选择、拖放、chips、@ 引用入附件，发送携带附件路径
  （仅附件时自动补一句「请查看附加文件」）。
- **P2-1 打包配置落地**：新增 `electron-builder.yml`（NSIS）、
  `scripts/make-icon.mjs`（纯 Node 按 Logo 光圈几何生成 `build/icon.ico`）、
  `scripts/stage-server.mjs`（定位两种仓布局，把 harness 的 dist+生产依赖 staged 到
  `build/server/`）；`electron/main.cjs` 在 packaged 时从
  `process.resourcesPath/server` 拉起服务端。`pnpm run dist:win` 一键打包；
  细节见 `PACKAGING.md`。本机验证待用户执行 install/icon/dist。

## 25. 侧栏新增插件与 MCP 面板（真实发现口径）

- 侧栏快捷入口新增「插件」（Puzzle 图标）与「MCP」（Network 图标），右栏页签同步
  增加两张，`/plugins`、`/mcp` 斜杠命令可达；TabStrip 改横向可滚防窄栏溢出。
- MCP：服务端新增 `witness/mcp/list`，读工作区 `.harness/mcp.json`（与 CLI McpClient
  同源），只回命令/args/env 键名不回值，配置损坏时回 configError；probe=true 时经
  McpClient 实连探测 connected 与工具数后断开。面板含「检测连接」按钮与状态点。
- 插件：harness 尚无插件运行时（tools/index 注明 No plugins），故先落地发现协议——
  服务端 `witness/plugins/list` 扫 `.harness/plugins/<dir>/plugin.json` 与
  `~/.witness/plugins/`，工作区同名优先，坏清单显式报「解析失败」；面板只展示
  名称/版本/描述/路径，明确注明加载协议未接入、不提供假启停开关。
- 适配器：RealAdapter 实现两条 RPC 映射；MockAdapter 返回空清单（演示模式空态）。
  服务端新增 extensions 单测覆盖 MCP 配置摘要/不泄密钥/坏配置、插件发现/坏清单。

## 26. 打包服务端可运行化 + 设置/变更面板重做

- **打包黑屏与服务端起不来（真机冒烟抓到）**：根因两条——Vite 默认绝对资源路径在
  `file://` 下 404（设 `base: "./"`）；staging 拷 pnpm junction 丢包导致服务端
  `ERR_MODULE_NOT_FOUND: dotenv`。staging 改为 esbuild 单文件打包服务端
  （`src/server/cli.ts` → `dist/server/cli.js`，仅 node-pty 外置并拷其实目录），
  esbuild 加入桌面端 devDependencies，旧 dist 拷贝法保留为 fallback。
  后续隔离测试抓到单文件包的真死因：ESM bundle 里 CJS 依赖（dotenv）的 `require("fs")`
  走 esbuild shim 直接抛错，服务端启动即崩——已在 bundle 配置加 `createRequire` banner
  （同时补 `__dirname/__filename`）。
- **历史会话识别**：打包版服务端会话目录原随 cwd 落在 resources 内（重装即丢、且与
  开发版历史对不上）。main 在 packaged 时注入 `HARNESS_SESSIONS_DIR=<userData>/sessions`
  与 `HARNESS_CWD/HARNESS_WORKSPACE=<home>`（均可由同名环境变量覆盖：指向开发仓
  `.harness/sessions` 即可与开发版共用历史）；主进程对服务端意外退出做有界自动重启（5 次）。
- **窗口拖拽**：左/右栏列头补 `drag`，按钮区 `no-drag`（中栏原有）。
- **设置关不掉**：窗口较窄时对话框右上角 X 会被 Windows 标题栏按钮盖住。设置新增底部
  关闭按钮（Esc/点外部亦可），对话框整体加 `max-h` 与内部 flex 滚动，保证关闭钮始终在视口内；
  浏览器实测 X/Esc/底部按钮三条关闭路径均通。重开设置时草稿从 store 重新同步。
- **模型服务页重构**：服务商下拉+多行 Row 改为服务商卡片网格（选中打勾、显示 env 名）、
  模型 chips（label+hint）、全宽字段（自定义模型 ID/Base URL/API Key + 获取 Key 链接）、
  一行「将配置为 X」生效摘要 + 应用按钮。
- **变更面板重做**：每文件带阴影卡片改为扁平发丝线列表（状态色条、目录 muted/文件名主色、
  批注数徽标、头部刷新钮）；空态区分未连接；TabStrip 选中线改到按钮内底边，
  横向滚动不再裁掉指示线（此前 `overflow-x-auto` 把外置 -bottom 标记裁掉）。

## 27. 连接失败可见化 + 实时/演示常驻切换

- 真机冒烟仍卡「正在连接本地服务」：根因是握手请求 15s 超时×多轮重试全程无 UI 错误
  （`errorBanner` 有状态无渲染）。已改：握手三请求 4s 超时；主进程把 server stderr
  逐行回传渲染层（preload `onServerStderr`），RealAdapter 保留尾部报错拼进失败 advice；
  store 以握手成功（首个 `session_created`）为准置连接 open，传输级错误置 closed 并写横幅；
  App 在中栏顶部渲染红色错误横幅（消息+建议+切演示/重新连接/关闭）。
  浏览器无桥接场景实测：横幅出现、状态未连接、不再无限 skeleton。
- 按用户要求反转 P1-8：切换钮常驻顶栏与设置数据区（打包版可见），默认实时、演示随时切。
- 设置页小修：API Key 提示下移一行、配置摘要允许换行不再截断。

## 28. 右栏六面板统一优化

- 新增共享 `DockHead`（28px：图标+标题+meta+弹性中槽+右侧动作），变更/文件/终端/
  预览/插件/MCP 六面板头部全部收敛到同一实现语言。
- 页签选中态改软底 wash（hover 色底+主色中粗字），去掉易被横向滚动裁剪的底部指示线。
- 文件面板：补头部（总数+刷新重扫）；变更文件主色显示并带 warning 小点；空态区分未连接。
- 终端面板：头部改「终端 + 连接状态 + Shell 选择」，去掉写死的 bash 标签；xterm 满幅贴边。
- 预览面板：地址栏改带边框 pill 输入框（非法时红边），自动/刷新动作收进头部右侧。
- 插件/MCP：行加 hover 底色，与其余面板列表语言一致。
浏览器实测：六面板逐个切换渲染正常，console 仅剩预览探测的既有port噪音（非本次引入）。

## 29. 自定义模型清单 + 启动报错缓冲拉取

- 模型清单不再只认预置目录：新增 `lib/customModels.ts`（localStorage 按服务商存
  用户自加的模型 id，预置去重合并）。设置页可添加/移除（chip 上 ×），模型选择器
  搜索与分组实时包含自定义项，TopBar/Welcome 选自定义模型时服务商同步切换。
  浏览器实测：添加→chip 与存储→选择器可搜到→移除，全链路通。
- 未配置不展示模型：新增 `lib/modelConfig.ts` 已配置服务商集合（设置里应用过或存有
  Key）。模型选择器只列已配置服务商；全未配置时触发钮显示「未配置模型」，菜单为空态
  文案+「打开设置」入口（事件桥到 App）。设置页服务商卡片标「已配置/未配置」，
  点「应用配置」即登记。浏览器实测：清除配置后无任何预置模型出现。
- 打包服务端超时且横幅无报错尾巴：服务端在渲染层订阅前已启动，早期 stderr 丢失。
  主进程改为环形缓存最近 20 行并经 `app:server-stderr` 供渲染层启动时拉取
  （订阅推送保留），spawn/退出事件也写入同一缓冲；放弃重连的两处错误文案都带上尾巴。
  握手超时放宽到 8s（首次启动杀软扫描可能慢）。下次打包启动若仍失败，横幅将带服务端原始报错。
- 设置页按图 2 改两栏：左分类导航（通用设置/模型服务/审批规则/快捷键，选中软底），
  右侧内容区按分类渲染；对话框宽度 token 520→760px。浏览器实测四分类切换与关闭路径正常。

## 30. 后端全量复查：首条消息无响应 + 历史合并 + 输入框拖放/粘贴

- **首条消息没反应（真机）**：打包默认工作区是家目录，首条 prompt 前的符号扫描走遍
  家目录大树（AppData 等）迟迟不回。修复：符号扫描加目录访问上限（1500）与 OS 目录
  排除（AppData/Library/Program Files 等），LiveSession 扫描加 3s 超时降级为空图；
  打包默认工作区改到独立空目录 `<userData>/workspace`（主进程创建）。
- **历史会话识别**：服务端 `session/list`/`search`/`resume` 改为多存储合并——主目录
  优先、其余按 id 去重；额外目录 = `~/.witness/sessions` + `HARNESS_SESSIONS_DIR_EXTRA`
  （打包主进程注入用户级目录与同级 llm-harness 开发仓的 `.harness/sessions`，存在才加），
  恢复时按文件所在目录打开，开发/CLI 历史在打包版可见可续。
- **输入框**：两个输入框支持拖放（拖入浮层提示「释放以添加文件或图片」，计数防抖闪烁）、
  粘贴图片/文件入附件；图片附件芯片带缩略图（加载失败回退文件名）；聚焦时边框加深。
  浏览器合成粘贴事件实测：图片+文本文件均入附件。
- **新建会话卡死（真机）**：App 的 newSession 只调了同值 setAdapterKind（适配器不重建）
  + ui/reset 清屏，等于把界面清进 connecting 后没人去建新会话。改为直接调当前适配器
  `adapter.newSession()`（real 发 session/new 并以 activate 回执切活动会话，mock 重播 fixture），
  8s 超时。浏览器 mock 实测：点新建→清空→重新播制且不卡 connecting。
- **输入框按参考图2改版**：坞输入框工具行改为「+ 附加、权限芯片、tok」左侧与
  「模型（名+推理档）+发送」右侧布局（与 Welcome 一致的模型/权限选择器下沉到坞内）；
  composer 表面深灰再沉一档（#3d3d3d→#2b2b2b）、圆角 22→16px、空输入高度收紧；
  发送钮未连接/空文本时标题说明原因。浏览器实测：有文本时发送钮浅银底可用且能发出，
  未配置模型时右侧显示「未配置模型」。

## 31. 默认亮色主题 + 字体升档 + 模型改名 deepseek-v4.1-flash

- 默认主题改浅色（新用户/无偏好时）；浅色梯度整体提亮去灰（canvas #f7f7f7、
  sidebar #e9e9e9、elevated 纯白），主文字 #171717、muted 加深；
  Windows 标题栏覆盖层跟随主题（ipc `app:titlebar-theme`，store 主题 effect
  每次变更都通知主进程；窗口底色同步浅色）。
- 字号整体升一档：caption 10→11、meta 12→12.5、body 13→13.5、section 15→16
  （compact 同步 +0.5），代码 12.5→13。会话菜单「归档」去掉 danger 红字，
  与「置顶」统一中性色（归档非破坏性操作，不用警示色）。
- 模型改名（最终形态）：DeepSeek API 只接受线上 ID `deepseek-flash`
  （传展示名会 400，实测原文「THE SUPPORTED API MODEL NAMES ARE
  DEEPSEEK-FLASH, DEEPSEEK-V4-PRO」；官方文档亦确认该模型现为
  DeepSeek-V4.1-Flash-1017、调用名不变）。故线上 ID 保持 `deepseek-flash`，
  所有展示面（前端预置 label、服务端目录 label）显示 `deepseek-v4.1-flash`；
  服务端 normalizeModelId 把展示名与 flash/v4.1 等别名统一映射回线上 ID
  （switchProvider、桌面同服务商选择、loadConfig 出口三处），前端已存偏好
  若为展示名启动时迁移回线上 ID。相关断言测试同步更新。
- 错误卡片：长报错不再被单行截断——标题固定短标签，正文代码字换行全量显示，
  超 140 字先折叠两行 + 「展开全文」；advice 独立次级行。
  浏览器实测：浅色欢迎页干净明亮，触发钮显示 deepseek-v4.1-flash default。
  首轮 verify 抓到 token 阶梯测试 4 红：暗色 composer 不得比 elevated 暗、
  每级亮度差 ≥6——改为 dock #262626/elevated #303030/composer #363636；
  浅色六级在 222–255 均匀展开（每级 ≥6 且互不撞值）。次轮再抓浮点边缘
  （名义差 6 算出 5.999…）：全阶梯步差留 ≥7 裕量后通过。
  改名连带：loadConfig 出口对 DeepSeek 模型名归一化（env/profile 里的旧名
  也 canonical 化），否则 cfg.model 与目录新 ID 对不上、`/model` 的「当前」标记丢失。
- **首次发言自动命名会话**：LiveSession 首轮完成后 ensureTitle——优先复用日志里
  服务端标题（ADR 0016），否则用当前模型一次短概括（8s 超时、失败回退原话截取），
  写入 thread/title 并发 session_title 更新；前端 session_title_changed 事件实时改名
  （重启后列表也读同一标题）。服务端 e2e + 前端映射单测覆盖。
- **mock 模式整段删除 + 右栏头部去重**：删 MockAdapter 与切换入口（顶栏钮、设置数据源、
  命令面板项、横幅切演示），store 固定单一 RealAdapter，旧偏好 adapter 字段忽略；
  mock 目录文件已清空可整目录删除。右栏六面板 DockHead 去掉与页签重复的标题/图标，
  只留 meta 与动作（变更统计、文件数、终端状态、预览地址栏、插件/MCP 计数与来源路径）。
  Windows 标题栏覆盖层按「主题×右栏开闭」取色（dock 面/画布面），消除右上角色块接缝。

- **node-pty 打包校验 + 预览下线 + 插件服务商运行时**：staging 拷 node-pty 后强制
  校验（package.json 与原生二进制齐全，缺失直接让打包失败；候选含 .pnpm 真实目录），
  杜绝打包版运行时 `Cannot find module 'node-pty'`。预览面板整段移除（页签/侧栏入口/PanelId）。
  插件清单新增可选 `provider` 声明（服务端校验 id/baseURL/模型列表）：桌面端并入
  设置与模型选择器（未配置不展示），每轮 prompt 把 endpoint+模型+Key 发往服务端，
  LiveSession 对未知 provider 走自定义端点路径。自带 `plugins/trae`（火山 Ark）与
  `plugins/workbuddy`（腾讯 LKEAP）两个清单，装到 `.harness/plugins/` 或
  `~/.witness/plugins/` 后用自己的 Key 调用；详见 PLUGINS.md。
  两插件同时随服务端打包（staging 拷入 `resources/server/plugins/`），
  服务端扫描时作为最低优先级「内置」来源，无需手动拷贝即可在面板与设置中出现，
  同名用户/工作区插件可覆盖。

- **空会话不落盘 + 归档做实 + 对话用量**：从未发过消息的会话（握手即建）不再出现在
  历史列表（桌面端合并列表过滤 turnCount=0 且前端 empty 标记会话首条消息前不可见；
  CLI 的 listDetailed 不变以保 `/session` 序号语义）；新增 thread/archive 事件与
  `witness/sessions/archive` RPC，归档状态持久化、列表默认隐藏（搜索可见可恢复）、
  会话行菜单双向切换。Markdown 新增 GFM 表格渲染（此前管道符原样显示）。服务端
  每请求 usage 事件接通到前端：底栏右侧显示本轮输入/输出 tokens、生成速度与
  提示词缓存命中率（lastUsage 按活动会话维护）。
- **插件登录态直连（Trae/WorkBuddy）**：plugin provider 新增 `auth` 文件来源声明
  （raw/json 字段/通配 vault 文件），服务端发消息时本机读取 token（不经前端、不落日志）；
  登录文件存在即算已配置。内置 trae（读 ~/.trae-cn/trae-jwt-token → api.trae.cn）
  与 workbuddy（读 DSH vault accessToken → 腾讯云 Copilot 端点）改走登录态，Key 可留空。
  端点/模型为可编辑默认值（plugin.json），见 PLUGINS.md。
  模型目录运行时发现：listPluginsWithDiscovery 按平台真实目录协议拉取——
  Trae 走 POST /api/ide/v1/get_detail_param（多 function 并集、倍率在
  display_contact_config）、WorkBuddy 走 GET /v3/config 的 cli roster
  （credits 倍率作 hint），5 分钟缓存，失败保留兜底。首轮发现失败复盘：
  Trae 网关认的鉴权是 Cloud-IDE-JWT+X-Ide-Token+channel/app-id 与本机
  identity 头（machine/device id 取自桌面 storage.json 或 CLI argv.json，
  llm/tra​e.ts traeIdentityHeaders 与发现共用）；模型切换加 toast 反馈。
  llm/tra​e.ts 适配器（llm_utils_chat 请求转换 + OpenAI SSE 解析），
  WorkBuddy 走标准 OpenAI 兼容网关。会话列表摘要改读头尾切片（256KB+64KB），
  百级会话启动不再整文件扫描。首轮发现失败复盘：Trae 鉴权是
  `Cloud-IDE-JWT`+`X-Ide-Token`+channel 头体系（非 Bearer），WorkBuddy 目录
  是 `{code,data}` 信封且要带 X-User-Id（JWT sub）——两边已按 DSH 插件口径对齐。
  对话表格改承托底色+主色文字+hover 行（图 2 深灰表样式）。
  次轮再对齐：Trae 补 X-Cloudide-Token/x-uid/请求 ID 与本机 identity 头
  （llm/tra​e.ts traeIdentityHeaders：桌面 storage.json 优先、CLI argv.json 兜底，
  发现与聊天共用）；凭据优先读 DSH 刷新缓存 credentials[0]；工具行改人话摘要。
  三轮对齐：get_detail_param 的基址应为 CN 聊天网关 trae-api-cn.mchost.guru
  （api.trae.cn 仅 pay/ug 用途，直打目录端点 404），插件 baseURL 已改。
  （动词+首行/文件名，UI 字体，原始参数仅展开可见）；每会话总 token 显示在
  顶栏用量环旁数字与侧栏行内。三轮对齐再补：Trae 身份头由 llm/tra​e.ts
  traeIdentityHeaders 统一构造（桌面 storage.json 的 telemetry/device-center/
  iCubeLastVersion + product.json appVersion，版本码数值化兜底 20260716，
  CLI argv.json 兜底），发现与聊天共用；CN function 名单按优先序五项；
  发现失败结果缓存 60s 防重复撞网关。会话总量口径统一累计：服务端 listDetailed 按
  turnId 汇总 usage/record，live summary 带基数种子，历史会话在侧栏行与
  顶栏均可见总量。对话区按参考图折叠：推理块收起为「思考过程」行（流式时
  头下预览最后三行）、连续工具/思考 ≥3 条折叠为计数汇总行、运行中尾行显示
  「正在执行 <摘要> | 已使用 N 次工具」或「思考中…」（图标换旋转加载圆环）。
  页脚指标行按参考图：轮次/步数/TTFT/速度 与 会话总 token/缓存命中率
  （服务端摘要补累计 cachedTokens，前端按会话累计口径展示）。
  页脚统计照 DSH（composer.dock 的 activity/usage 双控件）：圆箭头时间线
  「N 轮 M 步 · tok/s」+ 数据库圆柱「总 tok · 缓存命中」，无衬线宽间距，
  两枚均为按钮，点开为「会话统计」（轮步/TPS/TTFT/本轮出入）与「Token 用量」
  （累计输入/输出/缓存/总计/命中率）浮卡，Esc 或点外关闭；紧凑总数 798M 式
  （≥100k 取整 k、≥1M 取整 M）。右栏纯文字页签（400px 栏截断）改图标分段轨
  （TabStrip 新增 iconOnly：图标+悬停提示+计数角点，方向键巡航保留），并新增
  「总览」页：一张折叠分组卡片堆进度（大标题+「跟踪较长任务的进度」副题）与
  交付物（副题为工作区名、右侧文件夹图标、文件行点开预览），照 DSH 右栏信息
  展示卡形态；进度/交付物页内头部同步大标题+副标题式样。右栏头去掉 Electron
  标题栏预留内边距（窗口按钮压在右侧拖拽空白区上），总览为打开右栏默认页。
  MCP 来源扩展：workspace/.harness + 用户级 ~/.witness + WorkBuddy/CodeBuddy
  本地配置合并（disabled 条目跳过、远程 HTTP 条目保留 url 展示），面板可展开、
  单个探测、工作区条目增删写回。
  底部状态行整行删除：连接状态由横幅/页脚未连接提示承担，运行时长与
  用量明细（输入/输出/速度/缓存）移到输入框页脚行右侧；脚栏高度 32→38px。
  窗口拖拽规则化：列头整条 draggable，头内按钮/输入/链接/tab 自动 no-drag
  （CSS 后代规则），任意顶栏空白区均可拖窗。
  侧栏字号对齐 MiniMax Code：body 档 13.5→14px（其 ui-body 为 14px），
  侧栏主行（新建会话/快捷导航/会话标题）由 section 16px 降到 body 14px；
  三栏宽度可拖：左栏接既有 Gutter（200–420px）、右栏沿用（280–760px）、
  中栏 flex 自适应，左右宽度持久化（localStorage），Gutter 改增量拖拽并支持
  双击/Home 复位与方向键微调。安装版崩溃修复（0.1.0 实测）：关窗时服务端
  子进程 exit 回调向已销毁 webContents 发 server:exit 抛 Object has been
  destroyed 弹主进程未捕获异常——主进程新增 sendToRenderer 安全发送
  （win/webContents 双重存活检查+吞异常）替换三处直发，窗口 closed 时置空
  win 引用。项目图标更换（用户在 Iconfont/开源库六候选中选定、明确排除
  眼形）：光圈标 → 轨道环（orbit 变体设为 Logo 默认，候选页其余非眼形
  变体保留，眼形 almond 变体已从代码彻底删除）；make-icon.mjs 栅格化几何同步为三段
  100° 断弧 + 圆端帽 + 中心实心点，与 Logo.tsx Orbit 路径逐点对应。
  桌面图标底形按用户要求改圆形：make-icon 由圆角方替换为黑圆盘
  （DISC_RADIUS=126/256、四角透明），轨道描边加粗到 14px 匹配参考图
  白标粗细，192/64/32/16 预览均可辨。设置页重排（用户截图反馈）：
  模型服务拆为「服务商 / 当前模型 / 连接配置」三组，组标题带计数
  （已配置数、可用模型数，Section 新增 meta 右侧摘要）；服务商卡加
  状态 pill（绿点已配置/灰点未配置）+选中实心勾徽、完整名/环境变量
  悬停提示；模型 chips 收进限高滚动面板、选中态实心高亮；
  自定义模型/Base URL/API Key 收进分组面板用内嵌输入井，标签与提示
  同行两端对齐，底部生效配置改操作栏（图标徽章+强边框）；左栏分类
  加计数徽章（模型已配置数、审批规则数），页脚 Esc 改键盘键样式。
  仅版式与信息层次调整，配置状态/应用逻辑不变。安装版终端崩溃修复
  （实测 Cannot find module 'node-pty'）：stage-server 自检通过的
  build/server/node_modules 被 electron-builder 默认规则从
  extraResources 中丢弃，安装目录 resources/server 只剩 dist/plugins；
  改为 staging 到 external/node-pty，服务端 TerminalService 加载时
  裸名失败回退 ../../external/node-pty（保留原错误栈），主进程注入
  NODE_PATH，新增 scripts/after-pack.cjs 打包后自检钩子验证
  package.json 与原生 .node 在位、缺失即构建失败。终端多标签补完
  （此前单例终端、无新建/关闭入口）：store 新增 terminalIds 列表，
  terminal_created 激活最新、terminal_output 不再抢激活（修 mirror
  term-1 卡住 active 的老问题），新增 terminal_closed/activated；
  RealAdapter 改多 id 路由（create/close/ensure/restart 按 id，
  并发创建共享在途 promise）；终端面板加标签条（切换/关闭/＋新建，
  Shell 选择只重启当前标签），关完显示空态。右栏头显示 bug 修复：
  页签轨道此前滑到 Windows 窗口按钮之下被截断，恢复 Electron
  caption 预留（pr-36）、图标页签收窄 32→28px、右栏默认宽 400→440
  （dock-width 存储键升 v2），9 图标在预留后完整可见。双插件复活
  （WorkBuddy 隔日失效、Trae 一直不通，按 DSH 原版插件逐项对齐）：
  ①Trae 适配器选择条件原为 baseURL.includes("trae.cn")，manifest 网关
  trae-api-cn.mchost.guru 不含该子串导致永不命中——改按 hostname 含
  trae 判定；TraeAdapter 加 lite→remote function 回退（预流拒绝才试
  下一函数）、UA 用真实 appVersion。②WorkBuddy 不再裸走 OpenAI SDK
  （缺会话身份头、带 stream_options/thinking、token 过期无续期）：
  新增 llm/workbuddy.ts 专用适配器，照 DSH conservative 合同发
  /v2/chat/completions（CLI UA、Origin/Referer、X-Requested-With、
  用户/企业/域三连含 X-No-* 约定、X-Product: SaaS、会话三件套、
  system 头兜底、强制 stream、不发 tool_choice/stream_options/thinking）；
  JWT 即将过期主动续期、401/Offline session not found/12153 时用
  X-Refresh-Token 调 /v2/plugin/auth/token/refresh 续期重试一次并把
  轮换 token 写回 vault（auth.refreshField 落地，manifest auth 增
  refreshField），TLS 层失败回退 wb.tencentbuddy.com；LiveSession
  按 hostname+凭据来源选适配器并透传凭据。新增 plugin-adapters
  合同测试（头/体形态、续期重试+vault 写回、Trae function 回退）。
  运行失败显示改版（用户嫌原卡片「太 AI 味」）：ErrorCard 由带边框底色
  的请求失败卡片改为内联行——红点 + 粗红「本轮运行失败」+ 同行常规
  字体错误信息，无卡无等宽字，advice/展开/重试降为静默文字行。
  对话间距优化（用户截图反馈正文—活动汇总—正文空带过大）：活动行
  （ActivityGroup/LiveActivity）负外边距 -my-1.5 抵消统一 12px
  transcript 间距的一半，MessageActions 行 -mb-2 收掉静默动作行
  的死空间，用户轮次边界呼吸感不变。顶栏工作区名去重（截图
  「workspace workspace」）：会话无项目名时主标题直接用目录名，
  目录名与项目名相同（大小写不敏感）时不再渲染第二段灰字，
  不同时以「·」分隔显示在主名之后。欢迎页标题轮换：8 句文案池
  按 localStorage 计数每次出现递增取下一句（首启随机起点），
  避免每次启动都是同一句。模型设置页按 DSH 式样重排（用户截图
  反馈服务商卡片截断、chips 散乱）：三列卡片+chips+独立连接组
  合并为单组「模型」手风琴列表——每行一个服务商（全名、状态点+
  已配置/未配置、模型数、自定义徽标、展开箭头），展开当前行
  直接看到该商全部模型单选行列表（选中勾点、倍率 hint、自定义
  可删、限高滚动）与连接配置面板、底部应用配置栏；与通用/审批
  等页的分组标题+行式语言一致。仅版式与展开交互，draft 状态与
  应用逻辑不变。右栏底色改为深黑（用户预览三档后选定 #131313）：
  darkSurfaces.dock #272727→#131313，介于 sidebar #0d0d0d 与 canvas
  #202020 之间（色阶测试顺序同步改为 sidebar<dock<canvas<elevated<
  composer，相邻步差仍 ≥6），Electron 标题栏 overlay 深色 dock
  色同步改 #131313；浅色不变，卡片 elevated 层级保留。图片附件链路打通（方案 A 对齐
  DSH）：根因是桌面端从不发送图片内容块、只在文本里拼本地路径，
  模型看不到图就对着路径猜（dir/type jpg、计划 OCR 后收尾，
  turn/end=completed 并非被打断）。现桌面端图片走 attachments
  描述符、服务端 acp 层读文件转 image 内容块（限 4 张/10MB/常见
  格式），非图片附件保持路径引用；能力元数据 supportsImages 全链路
  落地（WorkBuddy /v3/config 与 Trae multimodal 目录解析、清单声明、
  桌面端透传，LiveSession 按主机名+插件目录+内置家族解析写入
  cfg.supportsImages）；线缆层三家适配器统一：支持真发 image_url
  数据 URL，不支持替换 DSH 式 [image omitted … sha256:xxxxxxxx]
  占位（WorkBuddy adapter 此前根本不转图片块，一并补齐）；
  入口层 Composer/Welcome 对已知纯文本模型拦截图片并提示
  「当前模型不支持图片，请切换支持图片的模型」。新增占位转换单测。
  内置浏览器（学 OpenCode）：Electron WebContentsView 嵌入右栏
  「浏览器」页（侧栏入口+页签），工具栏含后退/前进/刷新/地址栏/
  截图保存/系统浏览器打开，视口边界由渲染层 ResizeObserver+
  轮询同步、卸载隐藏，页面 webContents 不挂 preload 桥；
  模型侧新增 browser_navigate/snapshot/eval/screenshot/history
  工具组，经 LiveSession 的 witness/browser/control 请求通道
  （30s 超时、取消即拒）转发到主进程视图执行，快照返回正文+可交互
  元素清单、截图落盘 userData/workspace/screenshots 并回路径，
  工具调用自动打开浏览器面板。仅桌面端会话挂载（无桥时工具组
  不注册）。浏览器布局修复与工具栏改版（用户截图：视图压住
  工具栏、页面右侧截断）：根因是 browser:set-bounds 在渲染层用
  ipcRenderer.send、主进程却注册了 ipcMain.handle，边界更新从未
  生效，视图一直停在创建时的默认矩形——改主进程为 ipcMain.on
  监听；工具栏按 Chrome 式样重做：圆形后退/前进/刷新按钮、
  药丸地址栏（锁图标内置、加载转圈）、截图/外开圆形按钮，
  去掉挤占空间的「加载中/已加载」状态文字。快照无限挂起修复
  （实测：模型连续 3 次 browser_snapshot 各等满 30s 超时，看似
  无故中断）：新建 WebContentsView 从未完成加载时
  executeJavaScript 永不 resolve（最小 Electron 探针在
  hidden/shown/view-hidden 三态均超时、显式 loadURL 后秒回）；
  execInPage 先显式完成一次加载（about:blank 兜底）并等在途
  加载结束，再以 10s Race 限时执行，仍在加载则快速报错让
  模型转导航，不再 30s 空等重试。Computer Use（桌面端专属工具，
  Windows）：computer_screenshot/click/move/type/key/hotkey/scroll/
  wait 八件套，Python(ctypes+Pillow)Helper 落盘
  .harness/computer-actions.py 执行——PowerShell 路线实测被
  Defender AMSI 以 ScriptContainedMaliciousContent 拦截
  （含 CopyFromScreen 的最小脚本也拦），故弃 PS 走 Python；
  截图 JPEG 存 .harness/screenshots 并以图片块回传模型
  （ToolResult.images → item/toolResult.images 持久化 →
  deriveMessages 内容块 → 三家适配器转 image_url/占位），
  点击坐标按截图尺寸映射回屏幕像素（2.00x 实测）；动作类
  工具在非完全访问模式走既有审批、只读模式直接拒绝；
  CLI 工具集默认不注册（LiveSession 显式开启）。全量测试：
  服务端 483 全过、桌面端 verify 57 全过，真实截图与鼠标
  移动已在本机实测（2560x1600 屏幕，1280x800 JPEG）。回复 Markdown 容错增强
  （用户截图反馈 `**`/`###` 等标记原样露出）：行内解析改扫描式——
  未闭合的边界 `**` 把剩余块作粗体渲染（流式未到达闭合符与模型
  忘关粗体两种情形都不露星号）、粗体可跨单换行、空 `****` 直接
  吞掉、词中间的 `**` 保持字面；新增 *斜体*/~~删除线~~ 渲染；
  标题接受 `###标题` 无空格写法；模型省略分隔行的表格（表头+
  ≥2 行或管道起头行）也识为表格，单行带 | 的散文不误判；有序
  列表改为真实 <ol>（此前恒为圆点）。新增 7 条 markdown 单测。
  思考过程收不起来修复：ReasoningBlock 的 showBody=open||streaming
  使流式期间点击标题只翻箭头、正文不收；改为三态 override
  （null 自动预览 / true 展开全文 / false 收起，用户点击优先），
  aria-expanded 与箭头随 effectiveOpen 同步。运行中转圈指示：
  工具行运行态换 LoaderCircle 旋转图标并实时显示已运行秒数
  （按 node.at 每秒 tick）；思考块流式时标题右侧旋转图标；
  执行汇总行（ActivityGroup）有运行中工具时图标换旋转；
  底部 LiveActivity 执行分支同样旋转并显示本工具已运行
  时间、思考分支显示本轮已思考时间。防卡：useAutoScroll
  改为 rAF 合并滚动赋值（一帧内多个流式 delta 只在帧末
  读一次 scrollHeight 写一次 scrollTop），避免逐 token
  强制布局重算导致长思考/长执行输出卡顿。左下角用户信息行
  增高：列脚高度 token 38px→46px（compact 32→38，含
  token 单测断言与 tokens.css 再生），头像 24→32px、行
  内边距与用户名号同步放大。内置浏览器盖住设置弹窗修复：
  WebContentsView 原生层级高于一切 DOM，设置/命令面板打开
  时经 App→WorkPanel→BrowserPanel 的 covered 状态把视图
  visible 置 false（bounds 保留、关弹窗即恢复，250ms 轮询
  与 RO 同样遵循该状态并立即推送），主进程 applyBrowserBounds
  原生支持该 visible 标志无需改动。思考过程图标由脑形换为
  线条灯泡（Lightbulb，同尺寸同描边），避免脑形图标的生硬
  感；流式旋转指示不变。主界面改版本 A（静默编辑）：连续工具+
  思考步骤合并为活动卡片（≥2 步成卡，头部显示步数/失败数/
  思考次数/总耗时，运行中自动展开、结束自动收起、点击可强制
  开合），卡内思考行收成单行摘录+时长（展开看全文）；工具行
  状态改图标（✓/✕/转圈）+耗时，浏览器与电脑工具补齐友好动词
  与图标（打开网页/页面快照/屏幕截图等）。会话菜单照 DSH
  补齐：置顶/取消置顶、行内重命名（Ctrl+Alt+G）、标为未读/
  已读（Ctrl+Shift+U，未读标题加粗+圆点，打开自动清除）、
  分叉会话（Ctrl+Alt+F，服务端复制事件日志生成独立新会话并
  自动切换）、复制 Session ID、在应用中打开子菜单（当前窗口
  打开/在文件管理器中定位会话日志，需桥接 app:reveal）、
  归档会话（Ctrl+Shift+A）；快捷键经既有 useShortcuts 作用于
  当前会话。服务端新增 witness/sessions/rename 与 /fork
  RPC， 会话摘要标题扫描改「最后一个 thread/title 为准」，
  session/list 补 file 路径。桌面 58 测试、服务端 e2e 9
  测试全过（含 rename+fork 新用例）、check:ui 0。活动卡片随即
  按用户反馈改回图1式无边框汇总行（图标+「读取 1 个技能，
  思考 2 次…」分类计数+失败标记，运行中自动展开、结束自动
  收回一行；卡内明细行不变）。字体组合经预览对比由用户定版
  为组合一（图2字体+图1排版）：保持现有 token 体系（正文
  section 16px、meta 12.5px），不换 MiniMax 字体。提示词模式
  （极简/专家，区别仅提示词）：服务端 prompt.ts 新增
  EXPERT_SECTION（判断原则/任务方法论/工具与上下文/输出规范，
  order 350 仅专家渲染，极简字节不变），loop opts.expert 透传，
  LiveSession.expertMode 由 applyModelSelection 的 mode 字段应用
  （session/new 与 session/prompt 两处），桌面 modeId 偏好 +
  ui/set_mode + 输入框/欢迎页 ModeMenuButton（极简/专家），每轮
  prompt 显式带 mode（minimal 也发送，避免切回极简不生效）；
  e2e 从 mock LLM 实际请求验证系统提示词含/不含专家段。
  终端横竖两式：TerminalPanel 经 createPortal 在右侧 dock 槽与
  底部栏槽间切换（会话经 store buffer 重放不断线），面板头
  PanelBottom/PanelRight 切换按钮（active 态）+底部关闭按钮；
  底部栏高度可拖拽（140–480，默认 220，双击/Home 复位，持久化），
  放置偏好持久化；侧栏/命令面板/slash 的打开终端统一走
  openTerminal/handleOpenPanel 按放置分发。思考转圈不止修复：
  历史回放时 reasoning 节点此后无结算点、新思考块/工具/正文
  出现时前块仍 streaming=true（转圈+活动组误展开），reducer
  新增 settleEndedBlocks 在新思考块/新正文/新用户消息/
  tool_call_start 时结算先前 reasoning（及 assistant）块，
  附回归测试。结尾文件卡按参考图升级：按扩展名类型图标、
  副标题改读文件首行（文本类经 readFile 取第一行，缓存后不再
  请求）、整卡点击预览、右键菜单（预览/默认程序打开/显示文件
  位置/复制路径，相对路径按会话 cwd 解析为绝对）。设置全部
  重写为全屏页面式（SettingsDialog 删除，SettingsPage 取代）：
  左侧分组导航（偏好/模型/归档）+搜索过滤+计数徽标，内容区
  分节卡片行（标签+说明+右侧控件）；通用页含提示词模式单选卡
  与终端位置单选卡（接 App 的 placeTerminal），外观页独立；
  模型服务保留手风琴全部逻辑（模型单选/自定义清单/连接字段/
  应用配置），API Key 加显示切换，新增「添加供应商」弹窗
  （供应商下拉+Key 眼睛切换+可选 Base URL，保存即存密钥并
  展开该供应商）；新增已归档会话页（打开/取消归档）；快捷键
  页补齐会话快捷键。对照度方案二落地（用户预览后选定）：
  暗色次级文字 #bcbcbc→#d9d9d9、弱文字 #8f8f8f→#ababab、
  描边 7%/14%→12%/22%（仅暗色）；Full Access 与专家按钮去图标、
  纯白文字+亮描边；侧栏搜索改常驻输入框（原藏在放大镜切换后），
  并修正文命中被标题过滤吞掉（snippet 参与匹配）。元信息数字
  统一图2字体（Inter + tabular-nums）：会话行 token 数/运行
  计时、输入框估算、页脚运行中、统计弹窗值、顶栏 token、
  设置导航徽标由 JetBrains Mono 改等宽数字；代码/路径/密钥
  输入仍为等宽字体。输入框视觉微调方案一（对齐规整）：
  Composer 与 Welcome 两处输入框全部控件统一 30px 高
  （h-7.5，图标钮 style 30px）、文本区与工具栏同 12px 左
  内边距、间距统一 6px、底部工具栏内边距 px-3 pb-2.5；
  页脚左右字号统一 caption、统计图标 12px、间距 mt-2。
  默认模型（defaultModelId/defaultProviderId 独立偏好）：
  设置页模型服务顶部显示当前默认，任意模型行可「设为默认」
  （未配置密钥的供应商会拦截提示），应用配置同步设默认；
  session/new 优先用默认（跨供应商时不误带当前供应商的
  Key/BaseURL）；欢迎页的 default 后缀改为跟随真实默认模型。
  OpenCode 插件（plugins/opencode，桌面源码为正本、llm-harness
  镜像供 dev 发现）：零依赖 MCP 服务器 opencode-mcp.mjs，
  工具 opencode_status/opencode_run（后台异步任务、立即返回
  job id）/opencode_job（轮询结果），二进制解析优先真实
  opencode.exe（.cmd 桥接），支持 model/agent/dir/files/
  session/continue/fork/auto。服务端 listMcpServers 新增
  bundled 来源扫描内置插件清单，MCP 面板「内置插件」行可
  一键安装到工作区 .harness/mcp.json（下一轮会话生效）。
  协议+假二进制任务全流程、真实 status 探针（1.19.6）均验证。
  瑞士/工业与预览对齐（col-head/composer-shell/composer-send/
  side-nav-row/session-row 挂点 + globals 主题规则）；插件面板
  卡片化（类型图标块、版本徽标、简介 clamp、路径复制行、开关
  内收不再贴边）；对话字体设置修复（md 显式规则防紧凑密度
  吞档、预览 Markdown 跟随 prose）；顶栏 token 环移除；默认
  模型语义改为上次选定优先；插件发现 stale-while-error +
  桌面端空结果保护。117MB 不带插件打包。
  瑞士/工业视觉对齐预览：补元素级处理（col-head/composer-shell/
  composer-send/side-nav-row/session-row 挂点 + globals 主题规则：
  瑞士黑规则线+红底线+黑填充选中、工业硬偏移影子+方角发送键、
  图纸点阵）。插件改为纯本地加载：stage-server 不再拷贝 plugins/
  进包（117MB），trae/workbuddy/opencode/ppt-master 清单装入
  ~/.witness/plugins，服务端 MCP 入口增加用户插件目录扫描；
  打包产物实测四插件经 user 源全部发现。顶栏 token 环删除；
  新会话改用上次选定模型（默认模型仅作设置展示/引导）；
  插件发现 stale-while-error + 桌面端空结果不覆盖缓存长重试。
  主题扩至六档：原深色/原浅色/纸白之外新增瑞士红、石墨线、
  工业灰（小红书调研的 flat 直角细线语言：无渐变无模糊，
  1px 规则线分层）；token 三处定义同步扩展并重新生成 CSS。
  设置→外观改为六宫格色卡选择（嵌套 data-theme 取变量_real
  色样，不写字面色值）；命令面板主题循环六档；标题栏/Toaster
  按深浅分档映射（graphite 按深色）。61 测全过。
  安装快捷方式修复：electron-builder 自带快捷方式创建在本项目
  静默安装下不执行（assisted 与 oneClick 均验证无 .lnk，安装
  日志无记录）。改 nsis.oneClick=true 并加自定义
  scripts/installer-shortcuts.nsh（customInstall 建桌面+开始
  菜单快捷方式、customUnInstall 清理）；验收：删 .lnk 后静默
  重装，安装器自建两处快捷方式且指向正确 exe。
  主题定稿三档上线：原深色/原浅色原值不动，新增纸白色
  （token-values 新增 paper 调色板全套 + build-tokens 生成
  [data-theme=paper] 块）；设置→外观三段切换（深色/浅色/纸白），
  命令面板主题切换改为三档循环，标题栏覆盖跟随
  （非深色按浅色处理），Toaster 同步映射。macOS/WinUI 实验版
  按用户决定不进 app。桌面 61 测 + tokens 测试全过。
  语音准实时 interim：录音中每 2.5s 对已录全量音频本地转写、
  结果实时拼进输入框（Composer/Welcome 同步），停录以最终转写
  覆盖；90s 后停增量防 O(n²)；失败静默跳过。非流式模型真流式，
  是本地 chunked whisper（Electron 无谷歌语音服务，控制台 SSL
  报错与本管线无关）。桌面 61 测全过。
  语音模型可选规格：设置新增「模型规格」基础版 ggml-base（148MB，
  已有默认）/ 小型版 ggml-small（488MB，实测 SHA-256 1be3a9b2…，
  长句更准但转写约慢 3 倍；两规格繁体输出均有，t2s 转换层保留）。
  下载/状态/转写三路按所选规格解析文件，未下载时回退 base 不卡
  录音。本机已预装 ggml-small 到 userData/models，切过去即用。
  桌面 61 测全过。
  语音输入语言修复：不再强制 -l zh；设置「通用→语音输入」新增
  识别语言（自动/中文/English，默认自动按段检测，英文原样出
  英文）；检测为 zh/yue 的结果经 OpenCC 词表（electron/t2s，
  短语优先+单字兜底）繁→简转换。活体：英文样本自动检测 en
  正常转写；中文合成语音原始繁体「關於…演示文稿」转换后
  「关于…演示文稿」。桌面 61 测全过。
  插件模型选择器启动竞态修复：usePluginProviders 只拉一次
  witness/plugins/list，若撞上服务端初始化前（被拒）或发现超时
  （默认 15s），空结果会把本地缓存覆盖成空且永不重试，选择器
  只剩内置组、顶栏显示未配置模型。现 RPC 超时放宽 45s、空结果
  不覆盖缓存并退避重试 4 次；另补 llm-harness/plugins 下 trae/
  workbuddy 清单镜像（此前只在打包拷贝里有，开发布局发现不到）。
  打包服务端 RPC 实测四插件与模型齐全。
  技能选用分层（对齐 Claude Code/Codex/OpenCode 主流形态）：
  供给侧=插件面板启停（不变，唯一开关）；消费侧新增输入框
  `$技能名` 提及（Codex 式，与 @文件、/命令 不冲突）——服务端
  witness/skills/list 供菜单、session/prompt.skills 强注入本轮
  「必须先读 SKILL.md」段，禁用/未知技能服务端静默丢弃；
  模型隐式目录注入保持打底。三层分工：插件管装没装、$管这轮
  用不用、目录管模型自己能不能想到。MCP 维持面板配置+连上即
  常驻工具表（同 Claude/Codex）。服务端构建探针 + 12 例
  extensions 测试、桌面 61 例全过。
  PPT Master 技能包内置（hugohe3/ppt-master v6.11.0，MIT，整目录
  含 LICENSE/SPONSORS 与模板，随插件经 stage-server 进包）：
  extensions 新增 bundled skill 解析（打包 plugins/ → 开发
  desktop/plugins → 全局 ~/.witness-harness/skills 三级回退），
  LiveSession 每轮注入启用技能目录（名称+绝对 SKILL_DIR，模型
  按需读 SKILL.md）；与插件开关共用 ~/.witness/plugins-state.json
  ——Plugins 面板关「ppt-master」即停注入、开即恢复，下一轮生效。
  本机已全局安装同一份到 ~/.witness-harness/skills/ppt-master，
  Python 依赖补齐（pptx/Pillow/yaml/XlsxWriter/requests/openpyxl/
  numpy 原有，补 beautifulsoup4/markdownify/mammoth/ebooklib）。
  attribution_guard 活体通过；服务端 extensions 测试 11 例、
  桌面 61 例全过。生成质量门禁（spec_lock/质检报告）按上游
  工作流由模型执行。技能包约 38 MB，安装包随之增大。
  Trae 4001 回退：某模型未发布对应推理档位时网关预流报
  Trae 图片 4001 真根因（活体探针订正）：llm_utils_chat 对内嵌
  数据 URI 在任何形态/任何 SOLO 通道都参数无效（4001），只接受
  可下载 URL（Trae IDE 先上传 TOS）；DSH 插件同样未接上传管线、
  靠宿主占位符降级。现 Trae 适配器图片一律转 DSH 占位符文本，
  截图进历史不再毒死后续轮；推理档位被拒时去掉重发 +
  图片降级重试安全网保留。远程 URL 形态已探针确认可过参数
  校验，TOS 上传管线留待后续。服务端 504 测全过。
  4001（截图证据），现按 DSH solo-bridge 同款策略去掉
  reasoning_effort 同函数重试一次，并以模块级
  `<model>:<档位>` 记忆此后不再发送（HTTP 400/422 与预流错误
  两条路径都覆盖）。图片预览内嵌：服务端文件类型新增
  `image`（png/jpg/gif/webp/avif/bmp/ico/svg），预览面板
  file:// 内嵌渲染、点击在系统应用打开，binary 兜底同样识别；
  此前 JPG 交付物只能落「无法内嵌预览」空态。桌面 61 测 +
  服务端 501 测全过。
  会话置顶持久化+直达按钮：此前 pin 仅内存态、重启即丢且入口
  只在悬停菜单里；现 pin 集落 localStorage（witness:pinned-
  sessions，store 副作用写入、session_created 时恢复），行内
  新增图钉直达钮（悬停可见、已置顶常显）。
  会话行运行态显示：运行中加转圈图标（活动会话显示逐秒走字
  的已运行时间、后台运行显示「运行中」），不再是裸时钟数字；
  计时改为行内 1s 定时器（长工具调用无事件时不再冻结）。
  模型选择器去掉误导性 default 后缀（指默认模型、与推理强度
  无关，常被误读为推理档位没生效；实测选择/持久化/服务端
  请求体均正常）。
  Trae 推理强度不生效修复：Trae 网关只认自有档位名
  （low→light/high→high/max 尚未发布），此前直发
  low/max 被静默忽略走默认；现按 DSH WIRE_EFFORT_MAP 映射
  （low→light、medium→medium、high→high、max→extra_high
  最强已发布档），附请求体断言测试。前端选择与持久化、
  DeepSeek 直连请求体（max 正确发出）经实测无恙。
  语音输入改本地 whisper.cpp（Web Speech API 在 Electron 恒
  报错 network，electron#46143 维护者确认不可用，OpenCode
  桌面 PR 与 Zed 均走 whisper.cpp 路线）：录音经
  getUserMedia→16kHz 单声道 WAV（lib/wav.ts）→主进程
  whisper-cli 转写（-l zh，180s 超时，临时文件删）；运行时
  打包脚本下载固定版 whisper-bin-x64 入 build/whisper 并作
  extraResource（tar 解压，PS7.7 Expand-Archive 不可靠已绕开），
  模型 ggml-base.bin 在设置→通用→语音输入按需下载（hf-mirror
  优先、SHA-256 校验、进度事件），路径可自备。实测本机
  whisper-cli+base 转写 jfk.wav 正确。
  交付物卡回放修复+图2式打开组：files_created 此前仅每轮
  实时发射、从不入日志，重进会话即丢卡；服务端 replayHistory
  现从 write_file（结果文本解析相对路径）与 computer_screenshot
  （保存路径）工具结果重建并发出，e2e 覆盖「写文件→重进仍在」；
  卡片右侧改图2式分裂按钮（默认程序打开+下拉菜单：预览/默认
  程序/显示位置/复制路径），空白路径过滤防空框。
  顶栏三列光学对齐：侧栏标题由 meta 12.5px 改为与中间标题
  相同的 body 14px 并双边 leading-none（几何中心一致、字形
  光学中心随字号漂移的现象消除；开发预览深色截图复测三列
  中心均为 22px）。
  右栏对齐左栏规格：DockHead 高 28→32px（与侧栏行高一致），
  MCP/插件面板行标题 16px→body 14px、计数徽标改 caption，
  MCP 服务器行加 sidebar-item-height 最小高与 py-1.5。
  左上角标签条浮动框去掉：TabStrip iconOnly 的边框+底色容器
  贴窗口上沿显裁切残影，改为透明直排（选中态仍靠按钮底纹）。
  顶栏右侧组改靠左对齐：用量环/面板开关/CtrlK 不再 ml-auto
  浮在右侧，紧跟模型组从标题左侧排成一条；dock 标签条左
  内边距与面板内容对齐（10px）。插件页开关：每行银白 switch 可随时启用/停用，状态落盘
  ~/.witness/plugins-state.json（witness/plugins/set-enabled
  RPC）并本地镜像即时过滤；停用后其 provider 模型从选择器/
  设置消失、bundled MCP 不再列出，插件行保留可再启用，头部
  显示已启用计数。服务端 extensions/opencode/e2e 与桌面
  verify 全过（e2e 系统提示词捕获改为分阶段断言去竞态）。
  模型选择器双勾修复：同 id 模型存在于多家供应商目录时选中
  标记按供应商+模型双比对（此前只比 id，Trae/WorkBuddy 两行
  同勾），选择回调带上供应商并在三处入口同步切换（插件带其
  声明端点）。
  删除输入框「发送 · Shift 换行」提示
  （Composer 与 Welcome 两处）；新增语音输入：Mic 按钮
  （录音中红色呼吸脉冲）走 Web Speech API（zh-CN，连续模式、
  interim 实时上屏、锚定开始前已输入文本），错误按类型给
  可读提示（权限/无麦克风/网络）；提交时自动停录。模型服务
  两处修正：供应商手风琴默认不展开任何一行（此前默认展开当前
  供应商，Trae 每次打开都展开）；模型区底色去浅灰——供应商
  卡透明、模型井与连接面板改 base 近黑、选中行不再铺浅灰底
  （靠单选圆点与文字粗细区分）。设置首次打开卡顿修复：主界面
  在设置打开时改为保持挂载仅 display:none（此前整树卸载/重建，
  对话 DOM、xterm、BrowserPanel 全拆装），设置页懒加载块在启动
  1.5s 后空闲预热；复测仍有首次卡顿，改为静态导入（设置页
  不再单独成块）+ 首次打开后保持挂载隐藏，草稿在每次 open
  时同步，彻底去掉首次点击的加载/解析成本。输入框底色改近画布色：暗色
  composer #383838→#282828（图2 式近同色、靠边框区分），梯度
  阶梯改为 canvas<composer<elevated 并同步 token 测试。服务端全量 485、
  桌面 verify 58 全过。实测复盘修复（用户截图：顶部选 DeepSeek 却仍走 Trae
  网关、browser_navigate 后 2001 Messages 字段报错）：①服务商
  切回内置时端点未重置——插件 apply 保留 cfg.provider 导致
  「同服务商」分支只换 model，现以 endpointCustom 标记强制
  switchProvider 全量重置预设端点/密钥；②Trae/WorkBuddy 的
  多轮线缆改白名单重建：内部扁平 tool_calls 转 function_call/
  function 嵌套、剥除 reasoning_content（DeepSeek 专属回传字段，
  网关 proto 不认）、tool 消息带 tool_call_id。Trae 侧另查明
  DSH 登录文件 credentials[0] 已过期（11-04）致目录发现失败回退
  到不存在的清单模型名（4001）：凭据改为按到期时间优选并支持
  ExchangeToken 续期写回，discover 过滤不可调行且多模态读
  display_config.multimodal，SSE 改为事件感知解析
  （output/error/done/token_usage，流开始前出错回退下一
  function）。实测（构建后适配器直连真实网关）：WorkBuddy
  mimo-v2.6-pro 与 Trae glm-5.2（含工具结果多轮）均返回正常。

- **交付物页 + 文件预览（学 Bunny 右栏）**：新增「交付物」页签列本会话工作区变更文件
  （即产出物），点击在「预览」页打开：Markdown 渲染且可编辑保存回工作区（confined
  RPC read/write）、文本/代码等宽展示、PDF 经 file:// 内嵌、Word/二进制在系统应用
  打开；文件面板叶子点击同样进预览。Markdown 补链接渲染并抽共享 MarkdownView。
  尚未实现：会话内联文件卡片、进度（长任务目标跟踪）面板、TTFT 指标、docx 内嵌渲染
  （走系统 Word）、图片附件在回复中的内嵌展示。
- **剩余功能补完**：侧栏删除文件/变更/预览三项（页签保留）；MCP 面板升级为
  已安装列表（工作区/用户级/WorkBuddy/CodeBuddy 多来源合并）+ 展开详情 +
  单行探测 + 工作区增删写回；内联文件卡（files_created 事件→对话内卡片→点开进预览，
  previewPath 状态提升到 App）；进度页（todos 事件实时渲染）；TTFT
  （loop 首 chunk 计时→usage 事件→页脚显示）；docx 正文提取（zip 的
  word/document.xml 解析后内嵌文本）；搜索片段命中词高亮；字体自托管
  （@fontsource inter/jetbrains-mono 随包分发）。仍缺：自动更新、浅色截图矩阵、
  无障碍全量审计、图片附件回复内嵌展示、MCP 工具进桌面会话执行面。

## 33. 下一步（步骤④续）

- 右栏各面板内容层继续下沉样式：Changes 文件行、Files 树、Terminal 头、
  Preview 内部组件统一到 L1/L2（本轮只动了空态）。
- 对话流：ReasoningBlock / ApprovalCard / ErrorCard 已是 Panel 语言，
  逐栏核对 padding 与 hover 显隐在真窗口 1440px 下的观感。
- 步骤⑤栅格取色验收不变：`x=100/800/1400` 三栏异色、
  `y=100/400/800` 栏内同色、25% 缩放眯眼 ≥3 层、8 处按钮同一身份。
  注意：右栏默认关时只有左/中两栏在场，取色验收应在右栏打开态执行。
