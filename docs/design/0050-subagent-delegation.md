# ADR 0050 — 通用子 Agent 委派（DSH 式多智能体调用）

状态：已实现（核心链路）

## 背景

ADR 0015 的 `explore` 是只读、一次性的探索子 Agent。本 ADR 在其之上
泛化为 DSH（DeepSeek Harness）的多智能体调用方案：父 Agent 通过
`subagent` 工具把自足任务委派给子 Agent，子 Agent 在自己独立的
Session 中工作，父级只接收最终回复，中间步骤不污染父上下文。

## 方案（对应 DSH 子系统）

| DSH 机制 | Witness 落点 |
|---|---|
| `dsh-tool-subagent`（一实例一提供方一工具名） | 单个 `subagent` 工具，`mode` 参数区分 spawn / fork |
| spawn 后端（全新空对话，继承 cwd/模型路由） | `mode:"spawn"`：新 Session，任务 prompt 逐字交给子 Agent |
| fork 后端（以已完成轮次为起点，不含进行中轮次） | `mode:"fork"`：`Session.completedMessages()` 种子事件 |
| one-shot 前台（等结果，只回最终文本） | `run_in_background` 省略/false，结果 = 最终文本（长截断 16000 字并注明子会话路径） |
| continuable 后台（持久子 Agent + 结算通知） | `run_in_background:true` → `started subagent <id>`；结束时父会话收到通知（运行中 steer 到下一步，空闲时唤醒新一轮） |
| `send_message` / `interrupt_agent` / `list_agents` | 同名控制工具；邻接校验：只能给直接子级发消息、只能中断后代、子级可给直接父级发消息 |
| `maxDepth`（Host 设置默认 1） | `Config.subagentMaxDepth` / `HARNESS_SUBAGENT_MAX_DEPTH`，默认 1、钳制 0..3；超限返回出错结果而非抛错 |

与 DSH 的有意差异：

- DSH 用“每提供方一个工具实例 + 配置 `backgroundMode`”区分模式；
  Witness 工具面固定，用单工具 + `mode`/`run_in_background` 参数，
  前台为默认（one-shot 语义），后台是显式 opt-in。
- DSH 子级模型选择（`list_subagent_models`、按 Session 策略）未实现；
  子 Agent 默认继承父级 provider/model/reasoning 路由（与 DSH 默认一致），
  后续可按同一 seam 增加。
- DSH 实验性 agent-team（持久成员名册、邮箱任务板、Lead 协调）未实现；
  continuable 子 Agent + 控制工具是其底座，团队层可在此之上再建。
- persona / toolFilter（按实例配置）未实现；深度上限时工具仍在
  工具集里但调用返回错误（与 DSH 一致），`explore` 同样受深度约束。

## 关键机制

- **运行**：`core/subagent.ts#runSubagentRun` 在子 Session 上新建
  `AgentLoop`，继承宿主 adapter（Trae/WorkBuddy 路由不丢）、browser/
  computer 面与 extraTools；`allowAutoContinue:false`，步数上限 100。
- **审批**：子工具的审批经宿主桥回到父会话 UI（桌面端审批卡片会标
  `子Agent「描述」` 前缀；记忆规则 `accept_session` 照常生效）。
  桥必须把 turnId 改写为父循环当前轮次，否则宿主 stale-turn 守卫
  会把子审批误杀。无桥时（裸 core）一律 decline——不静默放行写操作。
- **续跑**：continuable 子 Agent 的注册表归顶层会话宿主所有
  （LiveSession 跨轮持久；裸 AgentLoop 场景注册表随 loop 实例）。
  运行时 `send_message` 进子 Agent 的 steering 队列（下一步边界送达），
  空闲时以该消息为 prompt 重新激活同一子会话（上下文保留）。
- **取消**：父会话 cancel 会 abort 该根下全部在跑的后台子 Agent，
  且不触发结算唤醒（避免“刚取消又自己醒一轮”）。
- **用量**：子 Agent usage 经 `details.subagentUsage` 回到父工具结果，
  与 explore 一样计入父级 tracker（ADR 0028）。

## 已知限制

- 并行子 Agent 共享同一工作区与 shadow-git 快照，靠任务划分文件范围，
  不是文件锁隔离；同时改同一文件会互相覆盖（与 DSH team 的提示词级
  协调同级，DSH 亦声明 prompt 策略不做 confinement）。
- 后台子 Agent 在父轮次结束时若正等待审批，审批会被父的回收逻辑
  decline（桌面端 5 分钟超时或父轮结束即拒）；空闲父会话的审批卡片
  正常显示在父转录里。
- 子会话文件与普通会话同目录，侧边栏列表可能出现子会话记录
  （审计友好，但未做隐藏标记）；`session/list` 未过滤。
