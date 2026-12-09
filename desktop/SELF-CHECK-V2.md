# v2 视觉修订自检（1440×900 单屏）

> 对照 `Witness桌面客户端UI提示词_v2.md` 的 D 节验收清单逐项打勾。
> 证据来自实际渲染截图（Electron + MockAdapter），非推测。

---

## D 节验收清单

| # | 检查项 | 通过标准 | 结果 | 依据 |
| --- | --- | --- | --- | --- |
| 1 | 表面分层 | 至少 3 层不同明度 | ✅ | base `#101114` / sidebar `#16181C` / canvas `#1A1C20` / elevated `#22252B` 四层可见 |
| 2 | 窗口 chrome | 无原生菜单栏，无双层 | ✅ | `Menu.setApplicationMenu(null)` + `titleBarStyle: "hidden"`；截图确认 File/Edit/View 已消失 |
| 3 | 顶栏分组 | 左 5 单元 + 右 3，组间竖线 | ✅ | 项目·目录·分支 ｜ 模型·权限 ｜ 用量环·Mock·⌘K，两处 `1px×24px` 分隔 |
| 4 | 侧栏选中 | 2px 指示条 + 微亮背景 | ✅ | 选中行为 `rgba(255,255,255,6%)` + 左缘 2px accent 竖条 |
| 5 | 图标系统 | 同一套线性 16px，无 emoji | ✅ | lucide `size=16` stroke `1.5`；侧栏/顶栏/面板 tab 统一 |
| 6 | 字阶 | ≥4 档可辨 | ✅ | 10 caption / 11 group / 12 meta / 13 body / 15 section / 22 welcome，全部走 token |
| 7 | 内容饱满度 | ≥25 个信息单元 | ✅ | 见下方计数，实测量 ≈38 |
| 8 | 右侧面板 | diff/terminal/files/preview 都有真内容 | ✅ | Changes 3 文件 +30−9；Terminal 6 行含 warning；Files 展开 2 层；Preview CSS 骨架 |
| 9 | 空态 | 描边容器 + 图标 + 说明 + action | ✅ | `ui/empty-state.tsx`，Changes 带「重新检查」action |
| 10 | 状态覆盖 | 5 状态点 + 审批卡 + 流式光标 + 脉冲点 | ✅ | 截图可见运行中/等待批准/已完成/失败/已归档 + 审批卡 + 底部计时 |

### 内容单元计数（第 7 项依据）

侧栏 6（分组标题×2 + 会话×6 计 8）｜顶栏 8｜对话流 12（用户消息、思考、2 读、2 写、1 bash、审批卡、正文×3、代码块）｜
Changes 5（统计 + 3 文件行 + 4 行 patch 可见）｜状态条 2 —— 合计 ≈38。

---

## v2 §1–§6 逐条

### §1 表面分层
- ✅ 四层材质，无纯 #000、无渐变、无发光
- ✅ 卡片 `1px rgba(255,255,255,.08)` + 顶部内高光 token `--color-inner-highlight`
- ✅ 卡片阴影 `0 1px 2px`、浮层阴影 `0 12px 40px`

### §2 控件尺寸表
- ✅ titlebar 38px（`--titlebar-height`）
- ✅ 顶栏 44px / padding 16 / gap 8 / 竖分隔
- ✅ 侧栏 item 32px / 6px 圆角 / 左 padding 10 / 13px
- ✅ 分组标题 11px·600 uppercase letter-spacing .06em
- ✅ 选中态 2px 指示条
- ✅ composer 14px 圆角、min 96px（Welcome 页）、两行 toolbar、图标按钮 28×28
- ✅ 能力 chips 32px / 999px / 1px 描边 / 14px 图标 + 12px 文字
- ✅ 卡片网格 3 列 / gap 16 / 12px 圆角 / 16:9 缩略图
- ✅ 字阶 10/11/12/13/15/22
- ✅ 图标 16px stroke 1.5
- ✅ 动效 150ms `cubic-bezier(.2,.8,.2,1)`

### §3 演示内容
- ✅ 侧栏 2 项目 / 6 会话，5 种状态全覆盖
- 运行中 `重构 auth-middleware 的 token 刷新`
- 等待批准 `修复 CI 里 flaky 的 upload 测试`
- 已完成 `给 terminal 面板加 PTY 后端` / `codex sidecar 协议调研`
- 失败 `diff 双栏虚拟滚动`
- 已归档 `清理旧的 approval 缓存键`
- ✅ 对话流：用户指令 + 流式 Markdown + 4 个工具调用（含耗时）+ 审批卡 + 带行号代码块
- ✅ Changes 3 文件，各 ≥8 行，双栏 + 行号 + +/- 底色
- ✅ Terminal 6 行构建输出 + 1 条 warning（`refresh window is 30s, narrower than the 60s clock skew`）
- ✅ Files 默认展开 2 层
- ✅ Preview 纯 CSS 页面骨架（浏览器 chrome + 侧栏 + 3×2 卡片网格）
- ✅ 全部走 MockAdapter，组件零硬编码

### §4 欢迎页
- ✅ 28px 品牌字标（Layers 图标 + Witness）
- ✅ 22px/600 克制欢迎语
- ✅ 大 composer（min 96px，14px 圆角，两行 toolbar）
- ✅ 横向能力 chips + 收起按钮
- ✅ 3 列最近项目卡片网格（16:9 CSS 缩略图）
- ✅ 视觉重心在垂直中线

### §5 空态
- ✅ 统一 `EmptyState`：240px 描边容器 + 20px 图标 + 13px 说明 + 12px action

### §6 顶栏与侧栏收尾
- ✅ 顶栏左右分组 + 竖线；用量环替换原进度条
- ✅ 侧栏底部 本地/云端 segmented + 设置齿轮 + 账号头像带通知点
- ✅ 无绿色浮标/吉祥物

---

## 本轮修掉的缺陷

| # | 症状 | 修复 |
| --- | --- | --- |
| 1 | Welcome 页与底部 Composer 同时出现，两个输入框 | 有对话节点时才显示底部 Composer |
| 2 | 代码块溢出画布、无右边界 | `w-full` + 头部背景 elevated + 阴影，宽度受 `max-w-[80ch]` 约束 |
| 3 | `## 改动` 原样显示 | markdown 解析器新增 heading/list/quote 块（上轮已修，本轮验证） |
| 4 | 会话标题被截成 `重构 auth...` | 移除行内常驻的模型徽章（改为 hover 才显示），标题获得全部宽度 |
| 5 | 原生菜单栏与自绘顶栏叠两层 | `Menu.setApplicationMenu(null)` + `titleBarStyle: hidden` |

---

## 仍未达标 / 未实现

| 项 | 说明 |
| --- | --- |
| 面板标签拖出成独立窗格 | 需要 Electron 多窗口 + 跨窗状态同步，本轮未做；标签顺序固定 |
| 面板标签拖拽重排 | 同上 |
| `@` 引用走真实文件系统 | 当前是固定候选列表；需 server 增 `witness/files/search` |
| `/` 命令实际执行 | 当前只填入命令文本；需 server 侧命令分发 |
| Preview 加载真实页面 | 需 dev server 端口发现协议 |
| 会话历史回放 | `session/list` 仅返回本进程内会话 |
| 逐 hunk 批注回注 | 计划中 M1 剩余项 |
| 壁纸（§8 设置页提到） | 未做；当前只有明暗/密度/字体 |
| 打包分发 | 未做 |

---

## 验证命令

```bash
pnpm typecheck   # tsc --noEmit
pnpm test        # 14 tests
pnpm build       # tsc -b && vite build
```

全部通过。harness 侧 `pnpm run check` 通过、`pnpm vitest run` 405 tests 通过。
