# Witness Remote

自用 Android 远程客户端，用来在手机上继续操作**电脑上同一个 Witness 会话**。

手机只安装一个 APK；电脑端使用 Witness 自带桥接能力，通过 Tailscale Funnel 暴露一个需要设备令牌的 HTTPS 入口。手机不需要安装 Tailscale，也拿不到电脑上的模型 API Key。

## 立即使用

先按「重新构建」生成 APK 并安装到手机。旧版可直接覆盖安装，配对信息会保留。

电脑上打开终端，进入 `pc` 目录：

```powershell
.\witness-remote.cmd status
.\witness-remote.cmd pair
```

`pair` 会显示一个 5 分钟内有效、只能使用一次的配对二维码和配对链接。打开 APK，点“扫描二维码”；如果相机不便，也可以手动填写 `pair` 显示的服务器地址和配对码。

实际公网入口以 `witness-remote.cmd status` 的输出为准，形如：

```text
https://<机器名>.<tailnet>.ts.net
```

配对完成后，在会话列表里点一个已有会话，或在底部新建会话。进入会话后才能输入；底部“停止”按钮只在 Witness 正在执行时出现。遇到需要确认的工具操作时，卡片会显示在对话里，可点“允许一次”或“拒绝”。

### 会话与双向同步

- 手机现在会读取电脑上已有会话的完整历史和文件生成记录；即使电脑端先打开过同一个会话，也能正常回放。
- 电脑端提交的指令会同步到手机聊天界面；手机提交的指令也会立即出现在电脑端同一会话里。消息、工具调用、结果和停止状态继续实时同步。
- 在会话列表长按任意会话，可以“归档会话”或“取消归档”，电脑端侧栏会同步更新。右上角菜单里的“显示已归档会话”可以查看已归档的会话。

### 发送图片和文件

进入会话后，点输入框左侧的“＋”，选择一张图片或一个文件，再点发送。每条消息最多 4 个附件；图片支持 PNG/JPEG/WebP/GIF，单张不超过 10MB；其他文件不超过 20MB。

图片会作为图片一起发给模型，并在手机和电脑的同一会话里显示；文件会保存在电脑端并把路径交给 Witness 读取。附件先上传到电脑，上传期间发送按钮会暂时禁用；附件令牌按会话隔离，换会话后自动失效。

### 切换模型

进入会话后，点输入框上方的模型标签（例如 `DeepSeek-V4.1-Flash ▾`），在弹出的列表里选择模型。列表只包含电脑上已配置的模型服务；选择成功后，手机会提示“下一轮对话生效”，电脑端 Witness 的模型名称也会同步更新。

- Witness 正在执行任务时不能切换，先停止任务。
- 电脑端模型选择器会同步改变，下一轮从手机或电脑发送的任务都使用新模型。
- 切换模型不会改变权限、沙箱、推理强度或默认模型设置，也不会把 API Key 传到手机。
- 如果电脑端当时停在设置弹窗等没有模型选择器的界面，手机会更新偏好并让 Witness 自动刷新一次，之后显示新模型。

## 已实现

- 手机与电脑读取**同一个 Witness 会话**，包括历史、实时输出、工具调用、审批卡片和停止操作。
- 手机与电脑的指令实时双向同步；手机可归档/取消归档会话；手机可上传图片和文件并在同一会话中发给 Witness。
- 修复历史回放：电脑端先打开会话后，手机仍能加载该会话的历史消息和文件生成记录。
- 手机端可查看电脑已配置的模型并切换；电脑端模型选择器实时更新，后续任务使用新模型。切换只更新模型与服务商，不改变权限或默认模型设置。
- 电脑端桥接嵌入 Witness 主进程，继承电脑当前权限、沙箱和推理设置；手机请求里不含模型 API Key，也不能自行提高权限。
- 电脑端设置左侧新增独立的「远程连接」页：状态与公网地址、暂停/恢复、已配对设备及最近活跃时间；二维码在带倒计时的弹窗中生成，支持过期重试、复制一次性配对链接和手动配对信息，不再以悬浮面板遮挡通用设置。
- 配对码一次一用、5 分钟过期、短时尝试限制；设备令牌只以 SHA-256 哈希保存在电脑上，手机端使用 Android Keystore 加密保存。
- Tailscale Funnel 公网 HTTPS 入口；管理接口只绑定 `127.0.0.1:43822`，不经 Funnel 暴露。
- 扫码配对（CameraX + ZXing）和手动输入两种方式。
- 断线重连并重新同步历史；电脑端切换会话触发历史重放时，手机会替换历史而不是重复追加。
- App 在后台时用前台服务保持连接（Android 13+ 会显示常驻的“连接状态”通知）。审批请求、任务完成/失败通知只在连接期间发出；断开后普通提醒立即清除，重连超时后连接状态通知自动消失。
- 电脑端审计日志、设备列表、撤销授权、临时关闭/恢复远程访问。

## 不包含

- 不提供 Windows 桌面画面、鼠标或键盘控制。这里的“操控”是通过 Witness 的代理、工具和终端在电脑上执行任务。
- 没有后台推送服务。手机被强制停止、系统清理进程或卸载 App 后不会收到通知；此时电脑端任务仍会继续，重新打开 App 会恢复同步。
- 手机不能发送语音，也不能直接编辑电脑上的源文件；图片和文件只能作为附件发送。
- Funnel 需要电脑保持开机、联网、已登录 Windows，Witness 正在运行，Tailscale 已连接且 Funnel 未被关闭。

## 电脑端命令

源码构建后，都在 `pc` 目录下用 PowerShell 执行：

```powershell
node dist\witness-remote.cjs setup          # 检查 Tailscale、设置 Funnel 映射并验证公网 HTTPS
node dist\witness-remote.cjs pair           # 生成一次性二维码；不要把二维码发给别人
node dist\witness-remote.cjs status         # 查看连接、公网地址和已配对设备
node dist\witness-remote.cjs devices        # 列出设备 ID、名称和最近使用时间
node dist\witness-remote.cjs revoke <设备ID> # 立即断开并撤销某台手机
node dist\witness-remote.cjs log 30         # 最近 30 条操作审计
node dist\witness-remote.cjs off            # 断开关联、保留端口隔离并撤销 Funnel 映射
node dist\witness-remote.cjs on             # 恢复监听（已配置公网地址时重新挂上 Funnel）
node dist\witness-remote.cjs pair-cancel    # 作废当前没有用过的配对码
```

发布包中同一组命令的入口为 `witness-remote.cmd`。

全新配置默认**不开启**公网监听，需要先执行 `on`（或点击设置页的「恢复」），再执行 `setup` 配置 Funnel。

若 `status` 提示 Witness 本地服务未就绪，重启 Witness 即可。若 `setup` 说 Tailscale 未登录，在该电脑的终端运行：

```powershell
& "C:\Program Files\Tailscale\tailscale.exe" up
```

首次使用 Funnel 时，还需要在 Tailscale 管理页面为这个 tailnet 开启 HTTPS Certificates 和 Funnel。`setup` 会打印需要打开的链接。

部分家庭路由器的 DNS 会暂时不解析 `*.ts.net`；`setup` 已带公共 DoH 验证回退，手机通常可以直接解析。若手机浏览器不能访问该域名，改用另一张蜂窝网络/Wi-Fi，或在路由器中改用能解析 `ts.net` 的 DNS。

## 安全边界

- 远程入口等同于操作你的 Witness；任何拿到已配对手机令牌的人都能查看会话、提交任务和审批。
- 公网只通过 Funnel 提供 HTTPS。设备令牌是 256 位随机值；未授权请求不会进入 Witness。
- 不要把 `remote-access.json`、配对二维码、配对链接或 `android/keystore.properties` 发给别人。电脑端配置目录为 `%APPDATA%\witness-desktop`。
- `remote-access.json` 内的 `adminToken` 当前明文保存（Windows 上文件权限位基本不生效）：同一用户下能读到该文件的本机进程即可调用管理接口生成配对码，因此它不应被拷出本机、放进云同步目录或随日志外发；设备令牌则始终只存 SHA-256 哈希。
- APK 内的会话令牌由 Android Keystore AES-GCM 加密；App 禁止系统备份和明文 HTTP（正式包）。
- 手机端只能调用白名单接口：会话列表/恢复/新建、归档、提交消息、停止、审批、模型列表/切换、附件上传、事件订阅；不能修改/读取电脑端 API Key 配置。
- 关闭远程访问后，已连接的手机立即断开，端口以拒绝模式保留（避免 Funnel 仍指向的端口被其他本机程序抢占），同时撤销 Funnel 映射；`off` 不是删除设备授权，令牌仍保留，需要彻底撤销请用 `revoke`。
- 会话记录、审批规则和历史文件都留在电脑上。测试过程中创建了几个演示会话，可在 Witness 中自行删除或归档。

## 文件

```text
pc/src/bridge.cjs              电脑端桥接
pc/src/cli.cjs                 管理命令实现
pc/scripts/remote-settings-ui.js 设置页「远程连接」界面
pc/scripts/patch-asar.mjs      生成并安装修改版 Witness ASAR
pc/installer/                  打包发布包使用的安装/恢复入口
pc/test/                       电脑端 Node 测试
android/app/src/               Android 客户端源码
android/scripts/               构建辅助脚本
```

发布包（APK、签名的 `app.asar` 补丁、安装脚本等）由重新构建步骤生成，不提交到源码仓库。Witness 升级会覆盖 `app.asar`；升级后如果 `status` 提示没有桥接，用新版本重新生成并安装补丁即可。

安装脚本会校验已安装 ASAR 是否与本包基线匹配，不匹配时直接中止（不会降级覆盖新版 Witness）；Witness 正在运行时要求先退出，显式传 `-Force` 才会强制结束。它只保存一次 original 备份，保留 `%APPDATA%\witness-desktop` 里的会话和设置。恢复脚本只换回原版 `app.asar`、清理 Funnel 映射，不会删除会话。

## 重新构建

源码在此目录下：

```text
pc/             电脑端桥接、管理工具、Node 测试
android/        Android 工程
```

电脑端：

```powershell
cd pc
npm install
npm run build
npm test
node scripts\patch-asar.mjs             # 只生成 build\app.asar.patched
node scripts\patch-asar.mjs --install   # 先退出 Witness；同时安装到本机
```

设置页里的「远程连接」界面源码在 `pc/scripts/remote-settings-ui.js`，由 `patch-asar.mjs` 嵌入 Witness ASAR 的渲染端。

Android：

```powershell
cd android
gradle assembleRelease
```

本机没有全局 `gradle` 时，可用 Gradle 9.9.2 或生成 wrapper。工程使用 AGP 9.3.1、JDK 17、compileSdk/targetSdk 35、minSdk 28。发布签名需要在你自己的 `android/keystore.properties` 和 `android/keystore` 里配置；这两项不会提交到仓库，请自行备份，丢失后不能覆盖升级同一签名应用。未配置签名时会得到未签名/调试构建，不能直接用于覆盖正式版。

## 验证记录

- 电脑端 Node 测试：配对一次性与哈希存储、Bearer 鉴权、SSE 实时更新、审批在手机/电脑两侧解决、设备撤销、关闭监听、桌面重放边界、重启后的标题恢复、模型列表与切换、桌面指令镜像、手机附件上传与会话隔离、手机归档，共 12 项通过。
- 真实 Witness 联调：新会话经修改版桥接收到模型流式回复 `OK`；修复手机新建会话在列表的排序、持久化标题恢复和桌面选择会话导致重复历史的问题。
- Android 15/API 35 模拟器实测：配对表单、会话列表、与原电脑会话一致的消息、工具卡片、审批卡片显示与电脑侧处理、手机停止任务；release 包通过 Funnel 公网网址配对、加载共享历史、发送并收到“公网测试成功”。
- 后台连接：前台服务保持 SSE；App 退到后台时任务完成提醒已通过系统通知记录确认；电脑端 `off` 后普通提醒清除，约 45 秒重连超时后连接状态通知和服务停止。
- 模型切换（独立测试实例，未改你的真实会话）：手机选择 `MiniMax-M4` 后，手机标签和电脑 Witness 选择器同时变为 `MiniMax-M4`；通过桥接跨服务商切到 `deepseek-reasoner` 后两端同步，且不需要刷新或重启电脑客户端。测试后已恢复原模型。
- 历史回放修复（真实会话数据副本）：先让电脑端“打开”会话，再由手机读取；手机成功收到 11 条历史更新（3 条用户消息、工具调用和回复）。另一个含文件的会话收到 177 条历史更新和 4 条 `files_created` 文件记录。
- 手机界面测试：打开含文件的历史会话后，工具卡片、历史消息、模型标签和附件按钮均正常显示。
- `apksigner verify` 通过（APK Signature Scheme v2，4096-bit RSA 自签名）；Lint vital 通过。
- 真机 HONOR 的配对已保留，升级 APK 不需要重新配对；所有模拟器测试设备已撤销。
- 未在实体 Android 16 手机上实测，也未完成相机扫码识别和手机端点击审批按钮的界面实测。审批决策的请求/响应路径已由电脑端协议测试覆盖；相机扫码代码通过编译但需要实体摄像头验证。模拟器为 Android 15/API 35，APK 的 minSdk 为 28，可直接安装在 Android 16 手机上。
- 远程连接设置页：独立左侧导航项、搜索过滤与原生页面切换通过；测试实例完成二维码生成、手动配对信息、配对链接/公网地址复制、倒计时过期与重新生成、暂停/恢复、撤销设备、无设备空状态和桥接不可用错误态验证。
