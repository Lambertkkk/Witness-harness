# DeepSeek Harness (DSH) 架构解剖

> 目标读者：从零手写自己 harness 的工程师。本文只写源码里查得到的东西——类型名、字段名、事件名、默认值均逐条读取；查不到的写 `未确认`。
> 源码：完整安装树 `C:\Users\liangyuan\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`（**287 个包**）。注意 `~/.dsh/profiles/node_modules/@deepseek-ai/` 里那 245 个条目是**指向这棵树的 Junction**，且只包含当前 profile 已装子集，统计必须用完整树。方法：读 README（尤其 Model Experience / Known Limitations 两节）+ 读 `.d.ts`；`lib/index.js` 是打包产物，只统计行数与字节数，不逐行读。

## 0. 总览

DSH 不是"一个 agent 程序"，而是**一个 agent 运行时框架 + 五套表面（web / headless / acp / sdk / sdk-minimal）共用同一棵核心插件树**。核心抽象只有四个：

1. **Cordis 上下文**——一切皆插件，服务经 `ctx.xxx` 注入，随宿主 fiber 自动注销。
2. **Session 事件日志**——append-only，是唯一真相；模型看到的 messages 是从日志**投影**出来的。
3. **工具执行流水线**——`tools/pre-execute → guards → tools/execute → tools/post-execute → finalizeContent → tools/result`，六段固定。
4. **Agent loop**——唯一实现 `ReactLoopAgent`，只做一件事：日志 → 请求 → 流 → 工具 → 日志。

规模（实测）：**287 个包**；`lib/` 下 JS 共 **901 个文件 / 602,305 行 / 36.8 MB**（其中 `dsh-client*` 62 个包、141 个文件、**326,140 行 / 25.0 MB**；非 client 部分 **276,165 行 / 11.8 MB**）；`.d.ts` **2,026 个文件 / 112,397 行 / 5.4 MB**；README（含中文）**566 个文件 / 48,316 行 / 5.4 MB**。这些是逐文件 `Measure-Object -Line` 的真实统计，不是估算。

## 1. 包依赖分层

分层不是目录结构，而是**服务可用性驱动的激活**（`dsh-base/cordis.patch.yml` 原文："Row order carries no load semantics (activation is service-availability driven)"）。所以下图是依赖方向（谁 inject 谁），不是加载顺序：

```
L5 表面/客户端   dsh-web-app  dsh-client-ui-*(约45)  dsh-acp  dsh-headless
                 dsh-sdk-jsonrpc-server  dsh-web-frontend
L4 传输/编排     dsh-api-gateway  dsh-typert-{protocol,registry,loader}
                 dsh-client-modules  dsh-client-connection
                 dsh-workflow  dsh-subagent(-spawn/fork/acp)  dsh-cordis-host-runner
L3 Agent/工具    dsh-agent-loop  dsh-agent  dsh-tools  dsh-ptc-runtime(-node)
                 dsh-tool-{fs,bash,pwsh,web,todo,subagent,workflow,ask-user,…}
                 dsh-system-prompt  dsh-persona  dsh-compaction(-basic,…)  dsh-skill
L2 领域服务      dsh-llm  dsh-llm-{deepseek,pi-ai}  dsh-llm-retry  dsh-token-meter
                 dsh-session  dsh-session-{format,catalog,persistence-jsonl,projection,…}
                 dsh-fs  dsh-fs-{local,sandbox,observation-policy}
                 dsh-sandbox  dsh-sandbox-{policy,local}  dsh-web  dsh-jobs
L1 基础设施      cordis  dsh-scope  schemastery  cosmokit
                 dsh-util-{crypto,time,values,workspace-path}  dsh-timeout  dsh-atomic-write
                 dsh-deque  dsh-chunked-list  dsh-storage(-json,-domain)  dsh-invariants
L0 装配          cordis-plugin-{loader,include,group,timer}
                 dsh-app-boot  dsh(launcher)  dsh-base / dsh-sdk-minimal / <mode> bundle
```

L0 不是"最底层"而是"最外层"：bundle 是 YAML 补丁，`insert` 出一棵树，树内插件各自声明 `inject`，Cordis 自己解拓扑。**依赖图是声明式的，你不需要写初始化顺序代码。**

## 2. 插件 / 组合模型

**(a) 问题**：一个 harness 要同时支持 CLI、Web、ACP、SDK、以及"只想要 12 个包的最小树"。`if (surface === 'web')` 散布各处会腐烂。DSH 的答案：**没有任何东西硬编码，包括核心本身**——`dsh-session` 在不在、`dsh-tools` 挂不挂、系统提示词有没有 identity 行，全是组合决定。

**(b) 关键契约**。`Context`（`cordis/lib/types/context.d.ts`）是 **Proxy**：

```ts
interface Context {
  extend(meta?: object): Context
  isolate(name: string, label?: string): Context
  intercept(name: string, config: object): Context
  readonly root: Context
  readonly baseUrl?: string
  readonly events: EventsService
  readonly logger: Logger
  readonly reflect: ReflectService
  readonly registry: RegistryService
  readonly fiber: Fiber
}
```

`extend`/`isolate`/`intercept` **不修改父上下文**，只生成子上下文；子上下文失效只回滚自己的注册。`isolate(name, label?)` 让**同一服务的两个实现共存**——这是多 agent 隔离的底座。`mixin` 把服务成员投影到 `ctx`，所以 `ctx.on(...)` 其实是 `ctx.events.on`。

```ts
class Service<C = any> {
  constructor(ctx: Context, name: string)
  static init / check / config / invoke / extend / tracker / resolveConfig
  readonly name: string
  [symbols.config]: C
}
type Inject<M> = (keyof M)[] | { [K in keyof M]?: M[K] }
interface Plugin.Base { name?: string; Config?: StandardSchemaV1; inject?: Inject<…>; provide?: …; intercept?: … }
```

`inject` 是**门控而非可选依赖**：声明 `inject: ['tools','shell','systemPrompt','shellEnv']` 的插件，在四个服务齐备前处于 `FiberState.PENDING = 0`，**一行代码都不执行**。这解决了"插件 A 想在 B 之前跑"的经典难题——不排序，等依赖。`FiberState` 枚举：`PENDING=0, LOADING=1, ACTIVE=2, FAILED=3, DISPOSED=4, UNLOADING=5`；`Fiber` 有 `restart()`、`update(config, noSave?)`、`effect()`；`ctx.plugin()` 返回 `Fiber & PromiseLike<Fiber>`。

`dsh-scope`（`lib/types/index.d.ts`）：

```ts
type ScopeKey = object                                   // 不透明、按引用比较
interface Scope { ctx: Context; rawDispose(): …; dispose(): Promise<void> }
function createScope(ctx, key: ScopeKey, options?: CreateScopeOptions): Scope
function bindScopeParent(key: ScopeKey, parent: ScopeKey): ScopeParentBinding   // 一次性，防环
function scopeChainOf(key?: ScopeKey): ScopeKey[]        // 最近优先 [key, parent, …]
```

README 明写：**"不是 sandbox，也不是授权边界"**——只管可见性与归属。这条自我限定让它可被复用而不被误当安全机制。

配置用 **schemastery**（`Config` 是 `StandardSchemaV1`）：`.volatile()` 字段是稳定引用，经 `.get()` 读；loader 遇到"只有 volatile 变化"时**不重启插件**，直接提交并 emit `loader/volatile-update`，比较用 `equalExceptVolatile`。YAML loader entry 字段：`id`/`name`/`config`/`group`/`disabled`/`inject`；API `create/update/remove/resolve/resolveGroup/await/locate`；`cordis-plugin-include` 支持 `path`/`initial`/`patches`/`enableLogs` 做分层配置。

`dsh-base` 的补丁里能读到两条硬规则：**"A patch replaces the targeted row's whole `config` rather than merging into it"**（补丁整块替换、不深合并，所以随模式变化的行不能放 base，必须进各 mode bundle）；行用 `id` 寻址、后写覆盖；`!!js` 允许内联表达式（如 `!!js "!ctx.get('profileContext')"`、`!!js dshHomePath('sessions')`）。

`dsh-app-boot` 是唯一启动器：

```
installFailLoud('dsh')
const ctx = await boot('dsh', resolveConfigPath(argv[2], process.env.DSH_SNAPSHOT))
```

- replay 模式启动兄弟文件 `cordis.snapshot.yml`。
- **required entry**：`agent-loop`、`webserver`、`modules`、`connection`、`headless-runner`、`acp`、`sdk-jsonrpc-server`——失败则整个 app 回滚退出非零；其余 enabled 插件失败只打 warning，启动继续。
- profile 住在 `$DSH_HOME/profiles/<name>/`，`package.json` 里 `dsh.profile.bundles: ["@deepseek-ai/dsh-base"]`。

**(c) 权衡**：服务可用性驱动激活 ⇒ 启动失败诊断链更长（`dsh-invariants` 正为此而生），换来组合自由、无中央初始化脚本。补丁整块替换 ⇒ 不能"只改一字段"，换来一行只有 2 层、最终值永远可预测。`isolate` 而非"每 agent 一进程" ⇒ 一个 agent 的 bug 可能拖垮进程，换来内存/启动成本低一个数量级、热路径无 IPC。

**(d) MVP**：抄 `inject` 门控 + `Fiber` 生命周期 + 服务随 owner 自动注销；抄简化版三层 YAML（base + mode bundle + 用户补丁）。简化 `isolate`/`intercept`/schemastery volatile（用普通 `ctx.plugin(obj)` + 手写校验）。跳过 `dsh-hmr`（插件源码与配置热重载，模块替换/Include 刷新/profile 配置变更共用一个队列，包安装在该队列之外）、`cordis-plugin-group`、`dsh-cordis-host-runner`（在 `node:vm` 里跑动态包，是给插件市场用的）、`dsh-plugin-manager`（从 Web 侧栏装卸 profile 插件）。

## 3. Agent loop

**(a) 问题**：流式过程中用户能插话（且区分"下一步生效"和"下一轮生效"）、能取消、崩溃后能精确恢复、重试不重复副作用、并行工具不乱序。

**(b) 契约**。`dsh-agent` 提供 `ctx.agents`（`AgentRegistry extends Service`），但**不创建 agent**——创建交给 `AgentFactory`：

```ts
interface AgentFactory {
  createAgent(ownerCtx: Context, options: CreateAgentOptions): Promise<AgentHandle>
  resume(ownerCtx: Context, options: ResumeAgentOptions): Promise<AgentHandle>
}
interface AgentHandle { agent: Agent; dispose(): Promise<void> }
```

`AgentRegistry.setFactory(factory)` 由 loop 在构造时调用，所以消费者（如 ACP 桥）只依赖 `dsh-agent`，不依赖具体 loop 实现。

```ts
interface CreateAgentOptions {
  readonly sessionId: SessionId
  readonly parentAgent?: Agent
  readonly meta?: { cwd?; parentSession?; isSeeded?; origin?: 'subagent'; delegationDepth?; agentPreset? }
  readonly inheritedEventCount?: SessionLogOffset
  readonly seed?: readonly SessionEvent[]
  readonly agentOptions?: AgentOptions
  readonly signal?: AbortSignal
  readonly setup?: AgentSetup
}
```

`setup` 是全文件最精巧处：`type AgentSetup = (agentCtx, agent) => AgentSetupCommit | Promise<AgentSetupCommit|void> | void`，`interface AgentSetupCommit { commit(): void }`。工厂**先 await setup（agent 尚未发布），再调用同步 `commit()`，最后才发布**。注释原文："observers can never see a partially configured world"。setup/commit 抛错或 owner 销毁 → 整个 scope 回滚，**两个 id 都不发布**。

`ReactLoopAgent`（`dsh-agent-loop/lib/types/agent.d.ts`）公开方法：`send(message, target, wakeup)`、`followup`、`steer`、`inject`、`cancel(cause, options?)`、`runMaintenance`、`whenIdle`；内部 `wakeDriver`/`kick`/`preStep`/`toolsChanged`/`turn`/`step`/`prepareRequest`/`buildRequest`。

Inbox 是**两个列表不是队列**：

```ts
type InboxTarget = 'next-turn' | 'next-step'
interface InboxState { readonly 'next-turn': readonly UserMessage[]; readonly 'next-step': readonly UserMessage[] }
```

`next-step` 在本步工具跑完后立即注入（打断当前计划），`next-turn` 等 turn 结束。这个二分是多数 harness 缺的。

取消：`CancelOptions { keepInbox?: boolean }`——"active turn is still aborted, but un-started and pending work survives"。**没有 step-only abort**；**没有内置 turn 预算**（用 `agent/turn-stopping` 外部约束）。并行上限 `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10`（`dsh-agent-loop/lib/types/constants.d.ts`），`1` = 严格串行，exclusive 调用单独作排序屏障。

**(c) 真实决策**：

- **每次请求都是日志的函数，不是内存状态的函数**。loop 的 `requestHeaderLogged`/`requestSurfaceGeneration`/`runtimeContext`/`systemPrompt`/`frozenMessages` 全是缓存，真值在日志。
- **header 与 body 分离**：`request/header` 只记 config + tools，**不记 prompt**（注释："the prompt is not part of the header"），所以 prompt 变化不打断 KV cache。
- **header 写全量还是继承**：首请求写全量；config 或 tools 变了写变更信封；显式消息序列开始写；surface 被替换或发生 image-offload 后写；resume 写。其余（未变化的 step、重试、同序列后续 turn）**继承上一个 header**；in-history 的 prompt 追加**不算**替换，继续继承。`request/context`（provider/model/contextWindow/route 的 `systemPromptUpdate`）只在变化时记。
- **loop 构造的请求被 `markAgentLoopRequest` 标记并深冻结**，修改会抛。理由：请求必须是日志的纯函数，插件偷改会让重试/恢复不可复现。
- **取消保留已流出文本**；**未应答调用**在历史里补错误结果：有 start 记录写 `Its outcome is unknown.`（只允许只读/幂等重试），无 start 记录写 `The tool call was interrupted before the Harness recorded it as started.`。对应 `TOOL_NOT_STARTED`/`TOOL_OUTCOME_UNKNOWN` 常量。被阻止派发的调用有独立码 `ABORTED_BEFORE_DISPATCH`，文本 `Error: tool call aborted before dispatch`——与"执行到一半失败"区分，模型能正确决策。

**(d) MVP**：抄 `next-step`/`next-turn` 二分、"请求 = 日志的函数"、工具 started/result 两段式（崩溃恢复全靠它）；抄简化版 header 继承（至少"config/tools 变了就重写"）。简化 `AgentFactory` 间接层（直接 `ctx.agents.create()`）。跳过 `withInitiator`/`withoutInitiator` 因果归属链、`runMaintenance`、`agent/turn-stopping`。

## 4. Session 日志（事件溯源）

**(a) 问题**：harness 最难的不是"调用模型"，而是"崩溃后如何精确恢复，且恢复出来的东西与崩溃前一模一样"。DSH 的答案：**内存里没有任何权威状态**——一切都是 append-only 事件；模型 messages 是一个投影，UI 是另一个，token 统计是第三个。

**(b) 契约**。`Session`（`dsh-session/lib/types/index.d.ts`，**普通 class 不是 Service**）：

```ts
class Session {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  get id(): SessionId
  readonly firstLiveSeq: SessionLogOffset
  readonly firstLifecycleSeq: SessionLogOffset
  get seq(): SessionLogOffset                    // 下一事件序号 = 日志长度（连续性契约）
  append<T extends SessionEventType>(type: T, data: SessionEventMap[T],
    ...opts: T extends SurfaceEventType ? [opts: SurfaceIntent<T>] : []): SessionEvent<T>
  get surface(): SessionSurface
  requestHeader(): EpochHeader | undefined
  requestContext(): RequestContext | undefined
  toolHistory(): ToolHistory
  deriveMessages(): Message[]
  deriveEventMessage(event: SessionEvent): Message | null
  // 已废弃、新代码禁止使用：eventAt / snapshotEvents / ownEvents
}
```

`append` 校验**同步且穷尽**：必须 lossless JSON（拒绝 BigInt/function/symbol/undefined/负零/非有限数/循环引用/稀疏数组/Map/Set/Date/class 实例）。且"一次迭代读、校验、复制每个嵌套值一次，所以有状态的 getter 无法给校验一个值、给存储另一个值"——防"校验通过但存进去不一样"。

`SessionHeader`（全 `readonly`）：`version: typeof SESSION_FORMAT_VERSION`（= **4**）、`id`、`createdAt`、`cwd?`、`parentSession?`、`isSeeded`、`origin?: 'subagent'`、`delegationDepth?`、`agentPreset?`。后两个的注释理由都是"运行时字段必须持久化"：depth 不持久则恢复的子 agent 会重置为顶层；preset 不持久则 resume 恢复错组合会重放模型无法应对的历史。

序号四种 brand（运行时消失，JSON/wire 上仍是普通数字）：`SessionSeq`（已存在事件/含端水位）、`SessionLogOffset`（间隙、前缀长度、读边界，可等于事件数）、`SessionSeqCursor = SessionSeq | -1`、`OptionalSessionSeq = SessionSeq | null`（缺失本身是数据）。

**surface：把日志投影成 messages**——最值得抄的机制。日志里有一堆不该进模型上下文的事件（`turn/start`、`assistant/attempt`、chunk、重试记录）。解法：surface 事件必须显式声明自己如何进入 surface：

```ts
interface SurfaceIntent<T> { surfaceOp: SurfaceOp; sourceEventSeqs?: … }
type SurfaceOp = 'append' | { op: 'replace'; startSeq: SessionSeq; endSeq: SessionSeq }
```

`replace` **遮蔽**一段已有 surface 区间——这就是压缩的实现：不删日志，只让某些节点不再出现在 `deriveMessages()` 里。非 surface 事件带 `surfaceOp` 编译失败，surface 事件不带也编译失败。`ignorable?: true` 只用于**同版本未知事件**。Assistant message 内嵌自己的 compact provider stream 并禁止 `sourceEventSeqs`。

```ts
function foldSurface(events, projections?): SurfaceFoldResult
interface SurfaceFoldResult {
  nodes: SessionSeq[]                                  // 当前 surface 顺序
  replacements: SurfaceFoldReplacement[]
  projectedMessages: ReadonlyMap<SessionSeq, Message>  // 按原始 seq 索引
}
class SurfaceManager implements SessionSurface {
  get replaceGeneration(): number   // 位置替换的单调计数
  get contentGeneration(): number   // 替换 + 插件消息变更的单调计数
  validateNext(event): void         // 提交前校验候选事件
}
```

`contentGeneration` 是关键：`deriveMessages()` 有缓存——纯尾部增长 O(新节点)，一旦 generation 变化就整体重建。这是事件溯源在热路径上不慢的原因。插件可注册**消息投影**（纯解释器）改变已有 message 内容而**不改变节点成员或身份**：`interface SessionMessageProjection<T> { type: T; project(event, context): ReadonlyMap<SessionSeq, Message> }`——`image-offload` 就靠它把老图片换成占位文本。

**append-origin vs replacement 的区分**（`isAppendSurfaceEvent`/`isReplacementSurfaceEvent`）也值得抄：模型可见 surface 是"被遮蔽过的"，**不能**用来生成人类可读 transcript——用户已看过的对话不能被后来的 replace 抹掉。两类事件是两个不同消费者的正确来源。

**格式版本**：`SESSION_FORMAT_VERSION = 4`。升级判据（值得逐字抄）——"当**旧运行时无法再以完整语义正确性处理新日志**时才升版本；'能解析不报错'不等于正确。只有结构性变化（header 形状、event envelope、核心事件语义、surface 机制）够格；**新增普通事件类型不升版本**（由 `ignorable` 覆盖）。拿不准就升。"

```ts
createSessionFormatCatalog({ currentVersion, codecs, currentEncoder, migrations, … })
catalog.readHeader(physicalHeader)        // 只读 header 不打开事件体（列表页用）
catalog.createRestore(physicalHeader, { recovery: 'recoverable'|'strict', validation: 'transformed'|'current' })
restore.decodeRow(row)                    // 一行一行喂，不保留整个物理行数组
restore.finish()
sessionFormatCatalog.encodeCurrentHeader(header, inheritedEventCount)
sessionFormatCatalog.encodeCurrentEvent(event)
```

descriptor 四态：`current`/`migration-required`/`unsupported`/`malformed`。迁移链**编译期静态装配**（`generated.ts` 是 codec 与 edge 顺序的唯一 owner，初始化即检查整条链**无缺口**）；profile **不能**增删或重排 edge——迁移是"历史契约"，若允许运行时注册，老日志可读性就成了组合的函数。四段各自解决：v0→v1 identity + 有限归一化（`steering/message`→`user/message`、`compact/*`→`compaction/*`、删 `turn/start.trigger`、补确定性 message id）；v1→v2 **把 Assistant 流内嵌进 message** 并做**改变基数**的引用重映射；v2→v3 转换/保留/拒绝三类规则；v3→v4 转换 + 引用重映射 + delivery-generation 校验（需 `createSessionFormatCatalogWithChildren(childFacts)` 绑定子事实）。v0 解码器有一处值得学："recoverable decoding 丢掉一整行坏行并保留前面前缀，**除非**后续解码到 `turn/end` 证明坏区已提交"——日志尾部坏了可截断，中间坏了致命。

**持久化 seam**（`ctx.sessionPersistence`）：

```ts
create(header)               // 新会话，拿写所有权
open(id, 'write'|'read')     // 单写者 / 只观察
stat(id)                     // header + revision（可选 eventCount/sizeBytes），不读日志
list()                       // 全部快照，不分页不过滤
flush()                      // 后端级持久性屏障
```

`SessionHandle.read(offset?, length?)` → `{ eventState, events }`，`eventState` 区分 `detached`（独占）与 `shared-frozen`（可能同时在后端缓存里），两者都可零拷贝采用。保证：读**永不返回 torn tail**；同 handle 重复读不会看到更旧状态；一个 session 在后端实例内只有一个写者。

`dsh-session-persistence-jsonl`：`root` 必填，`compression` 默认 `'zstd'`（`'none'` 存裸行）；路径 `<root>/--<normalized-cwd>--/session[.vN].jsonl`；**不可变历史世代**；发布用 POSIX `link()` / Windows 不带替换的 rename（独占发布）；flock + 信号量锁。

`dsh-session-checkpoint-policy`（**无配置**，纯 listener）是"崩溃不丢活"的关键，三个屏障：①`llm/stream` 之前（请求先落盘，崩溃不会重放未落盘请求）；②顶层工具体之前（记录调用**意图**先落盘，副作用之前就有持久记录，嵌套 dispatch 复用外层检查点）；③每个 `agent/pre-step` 边界（上一步提交的 response + 有序 tool results 全部落盘后才推导下一请求）。**fail-closed**：检查点失败则 adapter/工具体不运行；取消落在工具检查点 flush 期间 → `ABORTED_BEFORE_DISPATCH`，永不进工具体。它明确承认自己给的是"durable execution **intent**，不是 exactly-once effects"——需幂等的工具应把 `exec.callId` 当 idempotency key。

`dsh-session-query-sqlite`：独立派生 FTS5 库（**不要**指向 persistence 的库），`openAt: 'startup'|'first-search'|'never'`；base 配 `path: ':memory:'` + `openAt: never`（"挂载但永不打开"，精确读/标题/血缘仍可用，搜索返回 `SESSION_QUERY_SEARCH_DISABLED`）。`dsh-session-projection-cache`：`writeEveryEvents: 200`、`writeIntervalMs: 5000`；**永远不能领先于已提交事件**（崩溃只可能让检查点变旧，不可能变新）。

**(c) 权衡**：不删日志只遮蔽 ⇒ 日志单调增长（需要 spill/retention 配合），换来压缩可逆可审计、重试后历史不分叉。`deriveMessages` 缓存 ⇒ 需要维护 generation 计数器，换来长会话 O(新节点)。

**(d) MVP**：抄 append-only + `surfaceOp` 投影 + `contentGeneration` 门控（全套里性价比最高）；抄 `seq = log.length` 连续性、工具两段式、header 与事件流分离；简化版只做一个 checkpoint 屏障。简化格式版本机制（从 v1 起，但**留出 `version` 与 `ignorable`**）。跳过四段迁移链、catalog 静态装配、`detached`/`shared-frozen` 零拷贝区分、projection-cache、FTS5、`recoverable`/`strict` 四象限（MVP 用 strict，坏了直接报错）。

## 5. 工具系统

**(a) 问题**：工具是**唯一有副作用**的地方，所以它是策略、并发、超时、截断、审批、沙箱的汇聚点。

**(b) 契约**：

```ts
ctx.tools.register(definition)
function defineTool<S, O>(options: DefineToolOptions<S, O>): ToolDefinition<S, O>
interface ToolDefinition extends ToolSchema {
  output: ToolOutputDefinition
  execute(args: InferArgs<S>, exec: ToolRunContext): Promise<InferValue<O>>
  projectContent?(exec, result): …
  finalizeContent?(exec, result): …
  timeoutMs?: number
}
interface ToolOutputDefinition { schema: JsonSchemaNode; render(args, value): ContentBlock[]; presentationMeta?(args, value): … }
```

流水线（README 原文顺序）：`tools/pre-execute`（可扩展 allow/deny/ask）→ `ctx.tools.guard()` 单调 guard → `tools/execute`（around-dispatch 包装：超时/重试/指标）→ `tools/post-execute`（inspect/replace、附加上下文）→ `definition.finalizeContent` → `tools/result`（只观察冻结后的最终结果）。

- `ToolGuard = (execution) => string | undefined`，返回 reason 即拒绝，**单调**：后续 listener 不能把拒绝翻回允许。
- 只有 `tools/execute` 可替换 signal；registry 在调 body 前**重新 fuse** 调用者 signal（防包装层丢掉取消）。
- `finalizeContent` 对**所有结局**都跑（含流水线中途失败），必须 total 且不抛。
- `projectContent` 在 post-execute 策略**之前**跑，所以策略仍权威。
- schema 的 wire 投影是白名单：`schemas()` 只发 `name`/`description`/`parameters`，`timeoutMs`、`output`、`execute`、presentation 回调**永不上线**。
- 并发：`mode` 默认 `'native'`；`maxParallelSubCalls` 默认 `10`（`run_code` 内重叠子调用上限，`1` 严格串行）。parallel-safe 是 **opt-in 且只有 `true`**。
- `ToolRestriction { allow?, deny? }`；`ToolPresentationMode = 'native' | 'ptc' | 'both'`。

Schema DSL 是手写的：`ValueSchemaSpec` 是 `String|Number|Integer|Boolean|Null|Array|Object|Json|OneOf` 的 union。`ObjectValueSchemaSpec` 的 `additionalProperties: boolean` **必填**（没有隐式默认，避免"我以为它接受任意字段"）；`JsonValueSchemaSpec` 用 `type: 'json'`；`OneOfValueSchemaSpec` 要求 `oneOf` ≥ 2；`InferValue` 保留类型到 **16 层**容器深度。

**PTC（Programmatic Tool Calling）**：模型不逐个调工具，而是写一段程序（TS 或 Python）调 SDK。

```ts
const RUN_CODE_NAME = "run_code"
type PtcSdkLanguage = 'typescript' | 'python'
function createRunCodeTool(registry, options: RunCodeBridgeOptions): ToolDefinition
// 执行后端是独立 seam：
const spec = ctx.ptcRuntime.resolve({ program, bindings, cwd?, timeoutMs?, sandboxPolicy? })
const result = await ctx.ptcRuntime.run(spec)   // result.value / .logs / .error / .sandbox
```

错误 `kind` 是正交枚举：`exception | timeout | abort | worker-exit | invalid-output | output-limit | protocol | sandbox-unavailable`。绑定名必须**语言可移植**：`[A-Za-z_][A-Za-z0-9_]*`，避开 `PORTABLE_RESERVED_WORDS`（ECMAScript ∪ Python）、`RESERVED_BINDING_GLOBALS`（`console`、`__dsh_main__`）、`RESERVED_ERROR_MEMBERS`、`DUNDER_MEMBER`。

三条必须知道的权衡：PTC 下执行器**被折叠**（模型直调只能叫 `run_code`，但 SDK 子派发仍看到全部可见工具）；`run_code` **状态每次全新**（持久 REPL 被拒，因为跨调用状态对日志不可见、无法重建）；PTC 中间值**只在执行内有效**，不可从 replay 重建——这是程序化调用的固有问题，DSH 选择接受而非写进日志。

**截断与 spill**：`ctx.spillStore.saveText({ owner, source, suggestedName, content })` → `SpillRef { locator, bytes, retrievalHint }`。`dsh-spill-policy` 的 `maxInlineTokens`（示例 `12500`，省略即**关闭**）：文本与图片**共享**同一预算；两端各拿"扣除 notice 后剩余预算的一半"；文本可切，图片**整存或整略**；notice 自身超预算则放弃替换保留原文。notice 文案可直接抄：

```
(Omitted N bytes. Full formatted result stored at: /…/session-…/…-web_fetch.txt. Use read with offset/limit, or grep this path to search within it.)
```

底层 `dsh-output-retention`：`ItemRetainer { kind: 'head', maxItems }`、`TextRetainer { kind: 'headTail', headBytes, tailBytes }`、`formatRetentionNotice`、`truncateWithoutSplittingSurrogatePair`（**不切断代理对**，易漏）、`Omitted`。

**具体工具默认值**：`dsh-tool-fs` —— `readLimit: 2000` 行、`readMaxLineLength: 2000` 字符、`readMaxBytes: 51200`、`readStreamMinSize: 10485760`；错误码 `FS_NOT_FOUND`/`FS_STALE_VERSION`/`FS_AMBIGUOUS_EDIT`/`FS_NOT_OBSERVED`/`FS_TOO_LARGE`/`FS_SANDBOX_DENIED`。`dsh-tool-bash` —— 每次**全新 shell**（状态不持久）、`enableRunInBackground: true`、`promoteOnTimeout: true`（超时后**继续跑并转 job**）、非零退出是**结果**不是错误（`[exit code: N]`）、超时转后台返回 `[still running after <timeoutMs>ms; moved to background job <id>]`。`dsh-tool-ask-user` —— `mode: 'timed'` 或省略（blocking）、`timeout: -1` 无限等、**超时永远不等于批准**、活着的子 agent 不能调它。`dsh-tool-todo` —— `allowParallelInProgress: true`。

`dsh-fs-observation-policy` 是"事件门而非方法服务"的范例：它**不注册** `ctx.fsPolicy`，只监听 `fs/*`，所以删掉它不会在 DI 边界打断 `dsh-tool-fs`（工具退回裸 provider）。内部是"弱 owner→target map，三态 unseen / confirmed-absent / present-at-version"，**不做任何自己的文件 IO**，只把记录状态转成 provider 的可选 guard，由 provider 做原子新鲜度检查。

**(c) 权衡**：六段固定流水线 ⇒ 灵活性受限（不能插任意阶段），换来顺序可推理、guard 单调性可保证、`finalizeContent` 全覆盖。schema 白名单 ⇒ 模型看不到超时信息，换来 wire 体积与攻击面收敛。

**(d) MVP**：抄六段流水线（尤其 guard 单调性）、`schemas()` 白名单、`finalizeContent` 必须 total、parallel-safe 默认 false；抄 spill 的"截断 + 落文件 + 给路径"文案（这一条就能让长任务活下来）。简化 `ToolOutputDefinition` 的 `schema + render` 二元组（不需要 presentationMeta）、schema DSL（直接用 JSON Schema + 轻量校验库，手写 DSL 要到 20 个工具才回本）。跳过 PTC 全套（需独立进程 + 沙箱 + 可移植名检查，是 MVP 后第一个差异化功能而非基础设施）、`projectContent`、presentation 回调、`dsh-tool-call-timeout-policy`、`dsh-repeat-tool-reminder`。

## 6. LLM 适配层

**(a) 问题**：provider 差异（effort 命名、stream 格式、header 要求、图片预算、context window、重试语义）必须收敛到一个契约，且**不能让 provider 细节泄漏到 loop 或 session**。

**(b) 契约**（`ctx.llm` 是 `LlmRuntime`）：

```ts
stream(options: GenerateOptions): AsyncIterable<StreamChunk>
registerAdapter(providers, adapter): AdapterRegistrationHandle
listModels(provider): Promise<readonly LlmModelInfo[]>
resolveModel(provider, model, signal?): Promise<LlmResolvedModelInfo>
prepareCall(provider, model, signal?): Promise<PreparedAdapterCall>
interface PreparedAdapterCall { readonly model: LlmResolvedModelInfo; stream(options): AsyncIterable<StreamChunk> }
```

**`prepareCall` 是全层最关键的方法**。README 原文："After `agent/request`, `ctx.llm.prepareCall()` validates adapter-owned fields and resolves reasoning-effort and output-token defaults under the active turn signal. The loop retains **that exact adapter** through resolution, `request/header` logging, and dispatch."——解析、记 header、派发必须用**同一个 adapter 世代**，否则"我记了 effort=high 但派发时配置已变"，请求不可复现。

`LlmAdapter` 只有 `stream()` 是 abstract（"The only required method"）；`describe`/`resolveModel`/`prepareCall` 有默认实现。`GenerateOptions`：`provider`/`model`/`messages`/`reasoningEffort?`/`maxTokens?`/`stop?`/`signal?`/`sessionId?`/`purpose?: 'compaction' | 'session-title'`。`StreamChunk` union：`block-start`/`text-delta`/`usage`/`finish`，**每流必以 terminal `finish` 结束**；`BlockAssembler`/`AssistantStreamAccumulator` 负责拼装。扩展点是 waterfall：`'llm/stream': (this: LlmRuntime, options, next) => AsyncIterable<StreamChunk>`、`'llm/adapters-updated': () => void`（无 payload）。`LlmFailure { message, code, status?, providerRetryAfterMs?, requestId?, offloadImages? }`——注意 `offloadImages`：**失败里携带"要卸掉多少张图"**，直接把错误变成可执行的修复指令。

KV cache 的两个能力位（`LlmResolvedModelInfo`）：`type SystemPromptUpdate = 'in-history'`（该端点把 `messages` 任意位置最新的 `system` 消息读作完整系统提示，于是 loop 可**把变化的 prompt 追加在缓存历史之后**而非重写开头）与 `type ToolUpdate = 'in-history' | 'addition-only'`（工具只能追加不能改已有定义）。

**重试是独立包**（`dsh-llm-retry`），且**没有自己的配置**——策略住在每个 adapter 的 `retryPolicy` 上：

```ts
type RetryPolicyConfig = NormalRetryPolicyConfig | AlwaysRetryPolicyConfig
interface NormalRetryPolicyConfig { mode: 'normal'; maxRetries?; retryableCodes?: string[]; backoff? }
interface AlwaysRetryPolicyConfig { mode: 'always'; backoff? }
interface BackoffConfig { initialDelayMs?; maxDelayMs?; jitterRatio? }
function resolveRetryPolicy(config, path): ResolvedRetryPolicy
```

默认：**5 次**重试，codes `EMPTY_RESPONSE`/`RATE_LIMIT`/`SERVER`/`TIMEOUT`/`TRANSPORT`，退避 500 ms → 10 s，10% jitter。关键设计：**"重试在 durable agent-step 边界执行"**，每次计划重试**先落盘**再等待——`llm/retry`（非 surface）事件记 retry id/provider/mode/policy key/failure/scheduled delay，`llm/retry-started` 紧接重试开始前。于是"重试后的请求"和"原始请求"一样可重建；等待结束后 loop **在同一 open turn 内重跑失败 step**，历史不变。`Retry-After` 在策略边界内**替换**本地退避。**直接 `ctx.llm.stream()` 的调用仍是单次尝试**——理由很硬："a raw stream cannot separate already-emitted chunks durably"（已流出的文本无法撤回，日志无法表达"撤回半条消息"）。

**token 计量**（`ctx.tokenMeter`）：`measure(session, requestHeader?)` → `{ totalTokens, surfaceTokens, nodes }`、`estimateMessage(message)`。设计要点：**replay-based**（确定性、**零模型调用**，压缩/占用显示/遥测共用一个结果）；`totalTokens` 是"请求+响应压力"，`surfaceTokens` 是"仅 surface 的按路由定价总量"（= `nodes[].tokens` 之和），两个数**故意不同**；provider usage **只在请求信封完全一致时**才复用；固定启发式 **4 字符/token**，README 自认"underprices CJK text and JSON schemas"——占比只能当近似不能当总数；`measure()` 每次克隆 surface 节点，O(surface)。

**具体适配器**。`dsh-llm-deepseek`（Messages 协议）：`apiKeyEnv: DEEPSEEK_API_KEY`、`reasoningEffort: high`（`off|low|high|max`）、`maxTokens: 256000`、`maxRequestFilesBytes: 134217728`、`maxInlineRequestImageBytes: 20971520`、`maxImagesPerRequest: 600`、`filesApiTimeoutMs: 60000`。省略 `models` 时默认宣告 `deepseek-flash`（文本+图片）与 `deepseek-v4-pro`（仅文本），**context window 1,000,000**；model id **原样透传**到 wire，所以新模型无需重注册（但 GUI 选择需 catalog 条目）；同 provider 注册第二个 adapter 报 `DUPLICATE_ADAPTER`；`resolveAuth(connection)` 返回该请求凭证绑定的 headers + 可选 failure 回调，**上传复用按 endpoint + 认证 header 的 hash 隔离，原始凭证不落盘**。`dsh-llm-pi-ai` 是"多 provider 孪生"，在 base 里**挂载但休眠**：零路由、picker 零模型，直到 `llm-pi-ai:` 设置段提供 profile 才**实时注册**路由，段清空又掉——体现一条原则：**"哪些 adapter 存在"是组合，"哪些 provider 在跑"是用户的设置文档**。

**(c) 权衡**：`prepareCall` 钉死世代 ⇒ 多一次解析开销，换来请求可复现。重试独立成包 ⇒ 多一个包，换来"直接 stream 调用不会被静默重试"这条清晰语义。4 字符启发式 ⇒ 对 CJK 偏低，换来零成本、确定性、无网络。

**(d) MVP**：抄 `prepareCall` 的同世代语义、`StreamChunk` 必以 `finish` 结束、`LlmFailure` 带结构化 code + `providerRetryAfterMs`、`systemPromptUpdate: 'in-history'` 这个能力位（哪怕只支持一个 provider 也先留接口）；抄简化版"策略挂 provider 配置 + 先落盘再退避"。简化 token 计量（固定启发式 + provider usage 覆盖，不做双轨）。跳过 `dsh-llm-pi-ai` 休眠/实时注册、`AdapterRegistrationHandle` 原子路由替换、`attributionHeaders()`、`dsh-deepseek-llm-api-extensions`。

## 7. 系统提示词装配

**(a) 问题**：系统提示词不是一个字符串，是**十几个插件各自贡献一段、按 order 拼接、带模板变量和"独占"语义**的产物；且每次请求都要重算，却**不能让 KV cache 失效**。

**(b) 契约**（`dsh-system-prompt/lib/types/index.d.ts`）：

```ts
interface PromptSection { name: string; order: number; text: string | ((context: AssembleContext) => string); interpolate?; complete? }
interface AssembleContext { scope?: ScopeKey; signal? }
'system-prompt/assemble': (assembly: PromptAssembly, context: AssembleContext, next) => Promise<PromptAssembly>
'system-prompt/change': () => void
ctx.systemPrompt.section({ name, order, text })
ctx.systemPrompt.variable(name, provider)
ctx.systemPrompt.getSectionOrder(name)   // 仓库内贡献者用"集中分配的位置"
ctx.systemPrompt.getContextOrder(name)
ctx.systemPrompt.assemble(context?)
```

规则（全部有明确失败行为）：按 `order` 升序拼接，**order 相同按 name 的 code-unit 顺序**打破平局（所以冲突是确定性而非随机）；**恰好一个** effective `complete: true` 段落否则装配失败；`toolOrder` 里**必须恰好一个** `'<unlisted-tools>'` 占位符；`toolOrder` 配错在**第一次装配（第一轮）**才暴露而非启动时（启动校验更早失败，但装配期才知道工具全集）；仓库内贡献者必须用 `getSectionOrder(name)`/`getContextOrder(name)` 拿中央分配位置，不能硬编码数字；scoped 贡献**遮蔽**同名全局贡献。

默认段落与 order：`includeHarnessIdentity` 默认 `true`（order **−1000**，文本 `You are an AI agent powered by DeepSeek Harness.`）、`includeRuntimeContext` 默认 `true`、`personaPrefix` order **0**、`personaSuffix` order **10200**（**故意排在所有第一方指引之后**，这样"人设收尾"不打断工具使用说明）。

**运行时上下文的注入方式是 DSH 一个非常特殊的决定**：runtime context **不是 system message，而是被 loop 记成一条带 source 的 `user/message`**。`dsh-sandbox-policy` README 原文："The event stays log-only; before each request, the owner contributes the current fact to the full runtime-context snapshot, and **the agent loop logs that snapshot as a sourced `user/message`**." 理由：system prompt 变化会打断 KV cache 前缀，塞进 user 序列**尾部**就保住前缀；代价是模型看到"用户说了这些"，所以需要 `ContextForm = 'instructions' | 'catalog' | 'snapshot' | 'notice' | 'relay' | 'recall'` 与 `ContextSnapshotSection { name, text }` 标注来源。`SystemPromptMessageSource { kind: 'system-prompt' }` 则用于真正的 system message。

**具体贡献者**：

- `dsh-persona`：`prefix` 必填、`suffix` 默认 `''`、`complete` 默认 `false`、`includeRuntimeContext` 默认 `true`。**只能在 agent scope 挂载**——挂全局会与 prompt registry 自己的 `deployment:persona-prefix` 注册冲突并**大声失败**（by design：一个进程只有一个部署级人设）。`prefix`/`suffix` 是**模板**，`{{…}}` 组在**渲染时**（非装配时）严格按注册变量解析；空模板仍遮蔽全局段落，渲染时消失。`complete: true` 时"assembly still resolves contexts, tools, variables, and cooperative listeners，但 registry 把这段 prefix 恢复成唯一段落"——listener 也无法追加文本。
- `dsh-agent-instructions`：加载 `$DSH_HOME/AGENTS.md` + 项目链（项目根到 session cwd，**宽泛→具体**）。`maxBytes` **必填**（base 配 65536）、`maxSourceBytes: 1048576`、`projectRootMarkers: ['.git']`、`instructionFileCandidates: ['AGENTS.md','CLAUDE.md']`、`localInstructionFileCandidates: ['AGENTS.local.md','CLAUDE.local.md']`。三个关键行为：**不持续监视**外部编辑（成功的 fs 操作发现新的嵌套文件，session resume 重建基线）；超预算时**先省略更宽泛的文件**，最后才截断最具体的；`CLAUDE.md` 内容与 `AGENTS.md` 相同则**只渲染一次**。README 自列风险：**符号链接的指令文件会被跨信任边界跟随**——克隆的仓库可把树外文件内容当低权限 workspace 指引暴露；防护建议用 fs 策略门或 OS sandbox。
- `dsh-working-directory`：**该包不存在**（287 个包里查无）。工作目录由 `SessionHeader.cwd`（创建时固化）+ `dsh-sandbox-policy.workspaceRoot`（agentless 回退）承担，是否有独立包负责注入 → **未确认**。
- `dsh-time-context`：包存在，但未读其 README 细节 → order 与文本格式**未确认**。`dsh-file-reference`/`-local` 提供模型可见文件句柄文本（token meter 按此文本定价）。

**(c) 权衡**：section 化 ⇒ 需要 order 分配表与冲突规则，换来任意插件可贡献、可遮蔽、可替换。runtime context 走 user 尾部 ⇒ 模型分不清"用户说的"与"系统注入的"（用 `ContextForm` 标注弥补），换来 cache 前缀稳定。`toolOrder` 延迟到首次装配校验 ⇒ 错误更晚暴露，换来能校验工具全集。

**(d) MVP**：抄 `{ name, order, text | fn }` 三元组 + "恰好一个 complete" + name 平局规则（以后加段落不会打架）；抄 runtime context 走**尾部 user 序列**（直接影响 cache 命中率）；抄简化版中央 order 分配表（哪怕只有 10 段）。简化模板变量系统（`text: () => string` 即可）。跳过 `system-prompt/assemble` waterfall（数组 push 就行）、`suppressRuntimeContext()`、persona complete 模式、AGENTS.md 的项目根发现与嵌套刷新（先只读 `$DSH_HOME/AGENTS.md` + 当前 cwd 的 `AGENTS.md`）。

## 8. 压缩 / 上下文管理

**(a) 问题**：对话超过 context window 就死。方案有截断（丢信息）、总结（多一次调用、丢细节）、换模型（不一定有）、让用户管（最差）。DSH 的答案：**分层**——先无模型调用的剪枝，再总结，最后图片卸载，每层独立开关。

**(b) 契约与公式**。`dsh-compaction` 是 brand 包（事件声明、`checkpoint.d.ts`、`tool-pairing.d.ts`），`dsh-compaction-basic` 是策略实现。三种操作：**自动触发**（token 压力到阈值）、**按需**（`/compact`）、**显式区间**（`compactRegion()`）。触发公式（可逐字抄）：

```
threshold = floor(min(W × thresholdRatio, W − O − headroomTokens))
```

`W` = context window，`O` = 有效请求输出上限，`headroomTokens` 默认 **65536**。`thresholdRatio` 默认 **0.8**；`retainRatio` 默认 **0.16**（保留 `W − O` 的最新 16% 原文），`retainTokens` 是其互斥替代（必须低于阈值）；`maxTokens` 默认 = `headroomTokens`（含 provider 计入的 reasoning tokens）；`compactionRetries` 默认 **1**；`summarizationProvider`/`summarizationModel` 必须成对（空对则用"最新路由目标，然后 `AgentOptions` 对"）。

三层机制：

| 层 | 包 | 模型调用 | 关键参数 |
|---|---|---|---|
| 剪枝 | `dsh-compaction-tool-result-pruner` | **无** | 只在触发已达标后运行；`thresholdChars: 8192`、`headChars: 4096`、`tailChars: 1024` |
| 总结 | `dsh-compaction-basic` | **1 次额外请求** | 最老历史压成摘要，最近 16% 原文保留 |
| 图片卸载 | `dsh-compaction-image-offload` | 无（复用重试） | 只对 `IMAGE_OFFLOAD_REQUIRED` 且带 `offloadImages` 的失败生效 |

`image-offload` 细节值得抄：按模型请求顺序遍历 surface，**跳过 assistant 节点和已标记图片**，标记需卸载的数量，追加一条 `image/offload` 事件（按"当前 message-event seq + 深度优先图片索引"标识），**message 事件与 surface 节点身份不变**；随后重试，且**不消耗 provider 重试预算、不写 `llm/retry` 事件**。摘要失败走 `compaction/summary-error` 同步 waterfall，每轮多省略一些直到无可省略。

**(c) 明确局限**（README 自认）：压缩**不能**缩小 system prompt、tools、session prefix；**不能**拆分不可分割单元（如一个巨大 tool call）；多一次请求 = 多一次计费；4 字符/token 启发式在 CJK 与 JSON Schema 上偏低，触发时机可能偏晚；溢出恢复**只在 `CONTEXT_WINDOW_EXCEEDED`** 时触发。

**(d) MVP**：抄 `surfaceOp: { op: 'replace', startSeq, endSeq }` 作为压缩落地方式（**永不删日志**，只遮蔽，可逆可审计）；抄"先剪枝（零成本）再总结（一次请求）"的顺序（能省掉大量压缩请求）；抄双约束公式 `min(ratio × W, W − O − headroom)`（只写 `ratio × W` 会在输出上限很大时炸）。简化只做"自动触发 + `/compact`"两种操作。跳过 image-offload、`compactionRetries`、per-model 覆盖、`compaction/summary-error` waterfall、`dsh-output-retention`/`dsh-spill-policy` 的"文本图片共享预算"（MVP 分开算更简单）。

## 9. 权限 / 沙箱

**(a) 问题**：模型会执行任意命令、改任意文件。需要三层强度不同的约束：**审批**（人在环）、**文件效果策略**（沙箱模式）、**OS 级强制**（进程隔离）。DSH 做成三个独立服务，因为失效模式完全不同。

**(b) 契约**。审批（`dsh-user-approval`）：

```ts
ApprovalService.request(req)   // req: agent, tool, callId?, reason, signal, displayReason
// 结局：'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
ApprovalService.setPolicy(agent, policy)          // policy: 'ask' | 'never'
ApprovalService.setApprovalPolicy(session, policy)
'approval/request'  // waterfall
```

必须知道的边界：**只有一次性授权**（`allowed-once`），**没有** `allow-always`、没有记忆规则、没有 grant store（持久授权会在用户不知情时生效）；请求**不携带工具参数**——只有 name、reason、可选 call id，所以审批 UI 无法显示"要删的是哪个文件"；审批请求**只在 open turn 内有效**；`never` 策略**在交互派发之前**就确定性拒绝（CI 立场）；无 answerer → `unavailable` → **fail closed**。

沙箱（`dsh-sandbox` seam + `dsh-sandbox-policy` 策略 + `dsh-sandbox-local` OS 实现）：

```ts
type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
// 执行结果带 enforcement: 'full' | 'partial'；不可用 → SANDBOX_UNAVAILABLE，fail closed
```

`dsh-sandbox-policy` 配置：`mode` 默认 **`read-only`**（部署默认，session 从这里开始）、`workspaceRoot` 默认 `process.cwd()`（agentless 或无 cwd 的 session 的回退根，相对路径**加载即失败**）。策略解析公式（原文）：`effective = explicit grant ?? fold(events) ?? deployment default`。session 的模式切换就是**一条 log-only 的 `sandbox/mode` 事件**——"the switch IS its event"，没有带外状态，所以切换**靠 replay 跨重启存活**，两个 session 永不互相看见；workspace 身份**不需要事件**（`SessionHeader.cwd` 是不可变的根）；强制 provider 各自在自己的文件系统上规范化根，所以远端 `symlink/..` 路径**永不在 harness 主机上被解析**。

`dsh-sandbox-local` 平台 runner 链（**平台优先，探测次之**）：linux `bwrap` → Landlock；darwin Seatbelt；win32 ACL restricted-token。唯一候选**不探测**直接用；多候选按链顺序探测一次，第一个可用结论**缓存到 provider 生命周期**；无链或全探测失败 → `confine()` 拒绝，`SANDBOX_UNAVAILABLE`，**绝不静默无约束运行**。`runnerCommand` 覆盖是**操作者断言**（跳过功能探测，假设配置的 runner 诚实实现 bwrap 兼容 profile）。bwrap profile：只读 host root + 新鲜 `/dev` + **私有 PID 命名空间的 `/proc`**（procfs magic link 无法绕过挂载），`workspace-write` 再加临时 `/tmp` 与可写 workspace bind。Seatbelt：allow-default + `(deny file-write*)` + 从共享 `writableRoots` 派生的白名单，**每个根都 canonicalize**（Seatbelt 匹配解析后路径，`/tmp` 就是 `/private/tmp`）。**Windows 是 `partial`**：NTFS 硬链接跨路径别名同一文件对象、读不受限、被别的 AppContainer 工具 ACL 过的树对 Low-integrity 子进程不可读；每 session/workspace 对配**随机私有临时目录 + 独立 SID + 可撤销 ACE**（共享 workspace 写权限但不继承彼此临时权限）；新 provider 总选新临时路径与 SID，所以崩溃残留既不能阻塞也不能授权恢复的 session。

`dsh-fs-sandbox`：`read-only` 拒绝**每一次** mutation（`FS_SANDBOX_DENIED`）；`workspace-write` 只允许 canonicalize 到 workspace 根或平台临时区（`/tmp`、`os.tmpdir()`）；`danger-full-access` 不分叉。**读永远不受限**。与 bash runner 用同一套解析后策略，所以 fs 与 shell 限制在相同根上。

**升级路径**（bash 与 fs 共用）：模型看到 `[sandbox: file access denied under <mode> mode]`，可在**同一 turn 内**对**完全相同的命令**重试一次，带 `sandbox_permissions`（最窄足够宽模式）+ 一句 `justification`；那次重试触发的审批提示**就是用户同意的方式**；**只有真实被拒之后**才能请求更宽，被拒的升级对该命令**终局**；重复当前模式无需审批，更窄目标**执行前就失败**。

**(c) 权衡**：审批不带参数 ⇒ UI 无法展示细节，换来隐私与实现简单。沙箱 `partial` 如实上报 ⇒ 用户需理解残余风险，换来诚实（比假装 `full` 好）。同世界隔离（共享内核/文件系统）⇒ 容器/microVM 是替换整个能力而非"加一个后端"。

**(d) MVP**：抄 `read-only` 作默认 + 不可用即 fail closed；抄 `effective = explicit ?? fold(events) ?? default` 三级解析与"切换就是一条事件"；抄升级语汇（`[sandbox: ...]` 标记 + 一次性重试 + justification，模型对这段文本响应质量明显更好）；抄审批只做 `ask`/`never` + 一次性授权（**不要** allow-always）。简化沙箱只做你实际跑的那一个平台，且**只做文件效果**（不碰网络/进程策略）。跳过 enforcement `full`/`partial` 报告、runner 探测缓存、三平台实现、Windows ACL 诊断技能、`dsh-permission-presets`、`dsh-authorization`（OAuth 流）、plan mode。

## 10. 多 agent

**(a) 问题**：派生子 agent 有四种完全不同的形态，混在一起就乱：**fresh spawn**（干净上下文只带任务）、**fork**（复制父的已完成历史、继承 KV cache 前缀）、**out-of-process**（ACP/SDK/Codex/Claude Code）、**workflow**（模型自己写编排脚本扇出）。

**(b) 契约**。`dsh-subagent` 的 provider 三选一：`spawn`/`fork`/`acp`（`providerName` 默认 `spawn`/`fork`）；`dsh-subagent-spawn-in-process` 与 `-fork-in-process` 是进程内实现。配置：`maxDepth` 默认 **`1`**（`0` 禁止派生，`'provider-managed'` 交给外部 provider 管）、`maxActiveSubagents` 默认 **`8`**。工具侧：`provider`、`toolName`、`modelSelectionSettings`、`enableRunInBackground`、`backgroundMode`（`'one-shot'`/`'continuable'`）、`agentOptions`、`persona`、`toolFilter`、`maxDepth`。

**fork 的三条硬约束**（全是 KV cache 驱动的）：①seed **只到父最后一个已完成的 turn**，进行中的 turn **永不**包含；②seed **只捕获一次**，父后来的 turn 永不到达子；③**fork 的工具不能选择子的 LLM 路由**——故意如此，让复制的前缀**仍有资格复用 KV cache**，且父与子的 messaging 定义**逐字节相同**。这是"为缓存一致性放弃一点灵活性"的教科书案例。

**Workflow**：`ctx.workflowEngine.start({ script, meta, args?, parent, signal? })`，返回 run 暴露 `id`/`meta`/`result`/`cancel(reason?)`/`dispose()`，`stopReason: 'error' | 'cancelled'`。脚本是**纯 JS**（不是 TS），支持 top-level await，以 `return <json-value>` 结束；hook 有 `agent(prompt, opts?)`、`parallel(thunks)`、`pipeline(items, …stages)`、`phase(title)`、`log(msg)`。契约：`meta`/`args` 以**纯 JSON** 到达、**永不求值代码**（`meta` 必须含 `name`、`description`，可选 `whenToUse`、`phases`）；`result` **永不 reject**；**调用者拥有 run 且必须在每条路径上 `dispose()`**；工具**阻塞父 turn**，模型只看到最终结果、**永不看到中间子消息**；返回 `{ runId, agentsStarted, result }`，前台 `{ kind: 'foreground' }` / 后台 `{ kind: 'background', jobId, runId }`。`dsh-workflow-ptc` 复用第 5 节的 `ctx.ptcRuntime` 跑编排脚本——同一执行 seam 两个消费者。

**Agent Teams**（`dsh-experimental-agent-team` + `dsh-experimental-tool-agent-team` + `dsh-experimental-agent-team-profile`，均在完整 npm 安装树里，**不在工作 profile 树**）。它把**一个 session 变成一个团队**：该 session 的 agent 成为 Lead，创建具名 teammate，交换**持久消息**，在**共享任务板**上协作；消息与任务状态跨崩溃/重启存活。

配置：`maxMembers` 默认 **16**（含创建失败的）、`maxTasks` 默认 **256**、`maxPendingMessagesPerMember` 默认 **64**、`maxMessageBytes` 默认 **65,536**、`disposalTimeoutMs` 默认 **5,000**。工具侧 `freshProvider: spawn` / `forkProvider: fork`，九个工具分四类：`spawn_teammate`（仅 Lead）、`send_message`、`list_agents`/`wait_agent`/`interrupt_agent`（后者仅 Lead）、`team_task_create`/`_list`/`_get`/`_update`。

四条设计承诺（README 原文）：**"Durable log, derived state"**（Lead Session 日志是唯一真相，roster/mailbox/task 状态每次读都重放）；**"Process-local ownership"**（保证是"重试 + 去重"，**永不跨进程共识**）；**"Explicit authority"**（每个服务方法都收**确切的活调用者 `Agent`**，只有 Lead 能 spawn/reassign/interrupt）；**"Bounds that fail loud"**（每个上限都是受校验的部署值，耗尽报 typed error 而非复用 id/name）。

几个值得抄的机制：`spawnTeammate()` **先 append + flush 一条 `provisioning` 成员记录，再让 provider 创建子 agent**——provider 失败则 append 一条持久 `failed` 成员，**名字永不回收**。`sendMessage()` **先 append `team/message/queued` 并 flush，才尝试投递**；目标 receipt 只在目标 Session **已持久持有该 message id**（在 pending inbox 或已记录历史里）后才 ack 为 `team/message/delivered`——所以"inbox 接收与模型 claim 之间崩溃"不会重复投递。任务板是**完整版本化快照**，每次变更带 `expectedRevision`，过期调用者收到 `TEAM_TASK_STALE_REVISION` 而非覆盖；`task-<n>` id 需要安全整数后缀，id 空间耗尽报 `TEAM_TASK_LIMIT` 而非复用最后一个 id。`waitForChange()` 等**注册之后**发生的一次 roster/task/mailbox/live-status 边沿（10 秒到 1 小时），**只报告是否超时**，调用者随后重读状态。`interrupt()` 仅 Lead 可调，委托给 continuable-subagent 的 interrupt 路径，**只取消活 teammate 的当前 turn 且 `keepInbox`**，既不释放任务所有权也不删持久邮件。

`team/member`、`team/task`、`team/message/queued`、`team/message/delivered` 全是 **log-only**——永不进入对话 surface，所以协调记录不改动派生历史。`./invariant` 伴随包在 append 前重放每个候选 Team 事件并拒绝非法转移。

**per-session agent preset** 是配套机制（`dsh-agent-preset` + `dsh-agent-preset-registry`）：用普通 Cordis YAML 声明一个 Agent 的**子插件集合**（工具、prompt 段落、技能），定义**急切加载**，编辑只影响**之后创建的** Agent（已有 Agent 保留它正在用的组合）。`SessionHeader.agentPreset` 因此被持久化，因为"resume 时恢复错组合会重放模型无法应对的历史"。

**(c) 权衡**：fork 只到已完成 turn ⇒ 子看不到父正在做的事，换来 seed 稳定 + 前缀可复用。workflow 脚本纯 JS 不求值 ⇒ 少一点表达力，换来无代码注入面。工具阻塞父 turn ⇒ 父无法实时观察，换来模型只面对一个最终结果、不会被中间消息污染。

**(d) MVP**：抄 `maxDepth` 默认 1、`maxActiveSubagents` 默认 8（默认值就是安全阀）；抄 fork 的"只到最后一个已完成 turn"；抄子 agent 的 `agentOptions` 显式传（不继承，避免隐式耦合）。简化只做 `spawn`（fresh），fork 等有稳定 prefix-cache 再说。跳过 workflow 全套（高级差异化功能而非 MVP 必需）、`maxDepth: 'provider-managed'`、ACP 子 agent、`toolFilter`。

## 11. 技能 / 可扩展性

**(a) 问题**：模型能力边界应能**不重启、不改核心**地扩展：技能（按需加载的知识）、MCP（外部工具）、外部 hook（复用别的 harness 生态）、斜杠命令（人类直控）、定时任务、持久目标。

**(b) 契约**。

**技能**：`ctx.skills.register(...)`、`ctx.skills.registerProvider(...)`；调用策略 `modelInvocable`/`userInvocable`；`collectCacheMaxEntries` 默认 **128**；`'runtime'` 是保留 provider 名。`dsh-skill` 是注册表，`dsh-skill-filesystem` 从文件系统发现，`dsh-tool-skill` 给模型 `skill` 工具，`dsh-skill-badge` 做 UI 标记。技能**按需加载**：模型先看到目录（name + description），调用后才拿全文——控制上下文成本的标准手法。

**MCP**（`dsh-mcp-client`）：`transport`（`'stdio'`/`'streamable-http'`）、`serverName`（必须匹配 `[A-Za-z0-9_-]{1,32}`）、`command`/`args`/`env`/`cwd`、`url`/`headers`、`toolCallTimeoutMs` 默认 **60000**、`maxInstructionBytes` 默认 **32768**、`failOnStartupError` 默认 **false**（默认不因启动失败而整体失败）、`reconnect: { enabled, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 }`。工具命名 `mcp__<server>__<tool>`。`dsh-mcp-resources` 处理 resources（但 ACP 里 MCP resources 与 prompts **无消费者**）。

**外部 hook 桥**：`dsh-hook-protocol` 是共享协议——**exit code 2 = 阻塞**，其它退出码**不阻塞**；handler 类型里只有 `command` 被执行，`http`/`mcp_tool`/`prompt`/`agent` **跳过并打 warning**；`{"continue": false}` 被记录但**不生效**。`dsh-hooks-claude-code`：`configPath` 必填、`pluginRoot`（替换 `${CLAUDE_PLUGIN_ROOT}`）、`projectDir`（替换 `${CLAUDE_PROJECT_DIR}` 并设同名环境变量）、`defaultTimeoutMs: 600000`、`stderrSummaryMaxChars: 500`；hook 点 `SessionStart`/`UserPromptSubmit`/`PreToolUse`/`PostToolUse`/`Stop`/`SubagentStart`/`SubagentStop`（最后这个**只能观察**，不能阻塞也不能加 context）。`dsh-hooks-codex` 是 Codex 侧孪生。价值：**零迁移成本复用用户已有的 hook 生态**。

**斜杠命令**：`ctx.commands.register({ name, description, input?, handler, definitionId?, recordInput? })`，handler 返回 `{ kind: 'success'|'error', text? }`。语法：**字节 0 位置的 `/`** + 小写名（字母/数字/`_`/`-`）+ 行尾或空白，名字之后**包括分隔空白**全部是 `rawInput`。不构成命令或名字未知的行**被 adapter 拒绝**，不会变成模型 prompt。命令**不产生模型消息**，但每次被接受的运行**记进接收 agent 的 session 日志**，UI 在模型历史之外渲染结果。`recordInput` 默认 `true`（若命令自己的权威域事件已带 payload 就设 `false` 避免日志重复）。同一 scope 注册同名**抛错**；agent-scoped 注册**遮蔽**同名全局定义（只对该 agent）。`definitionId` 是稳定的、插件命名空间化的身份，与展示文案和执行 `commandId` 都无关。

**定时任务**（`dsh-schedule`）：`schedule_create`/`_list`/`_delete`/`_update`；六个时间选择器**必须恰好用一个**：`after_seconds`、`at`、`every_seconds`（≥60）、`daily`（`{time, time_zone}`）、`weekly`（`+ weekdays`，ISO 1–7）、`cron`（五字段 Vixie + IANA zone）。`title` **必填**、trim 后非空、≤120 字符，**创建永不从指令派生标题**；`deliveryHistoryDays: 30`、`deliveryHistoryRecords: 200`。交付 = 向原 session 的 inbox 追加 `followup()`，**`session/flush` 成功才算持久交付**；任务行与 session 持久化是**两次独立写**，所以崩溃可能"重复交付同一条提醒"（README 自认）。架构事实：schedule **不能在 headless 或 SDK-only 组合里单独挂载**——交付需要 Host Web Session controller + persistence backend，即这个子系统是**surface 绑定的**。

**持久目标**（`dsh-goal`）：`defaultMaxGoalRounds: 256`；四态 `active`/`paused`/`blocked`/`complete` + 一个**进程本地的"自动续跑已武装"标志**（"continuation permission remains process-local rather than durable"）；每 session 最多**一个**当前目标，未完成的必须先 edit/pause/resume/block/clear 才能被替换；投影 key `goal`、**state version 6**、host state 保留"最新有效当前目标 + 所有用过的 goal id + 第一个严格 replay 失败"。明确不做：并行目标、独立目标数据库、完成性的 evaluator 认证。

**(c) 权衡**：技能两段式加载 ⇒ 多一次工具往返，换来上下文成本可控。MCP `failOnStartupError: false` ⇒ 静默降级风险，换来一个坏服务器不拖垮整个组合。hook 桥只执行 `command` ⇒ 表达力受限，换来不引入远程执行面。

**(d) MVP**：抄技能"目录 + 按需全文"两段式；抄 `mcp__<server>__<tool>` 命名 + `failOnStartupError: false`；抄斜杠命令"不产生模型消息但记日志"的分离。简化命令只做 `name + handler`（不要 `definitionId`/attachments/agent-scoped）。跳过 hook 桥全套（除非已有 Claude Code hooks 要复用）、`dsh-schedule`、`dsh-goal`、`dsh-mcp-resources`。

## 12. 客户端 / 宿主拆分

**(a) 问题**：同一核心要同时喂浏览器 GUI、一次性 CLI、ACP 自动化、嵌入式 SDK、桌面应用。天真做法是"核心 + web server + React app"，然后 web 的每个功能都往核心加 `if`。DSH 的答案：**UI 本身是插件树**——`dsh-client-*` **62 个包**（`dsh-client-ui-*` **53 个**），每个是独立 UI 插件，`package.json` 里声明 `dsh.client`。

**(b) 契约**。三个面：**Host** `dsh-host-*`（8 个：`webserver`、`frontend-static`、`plugin-inventory`、`directory-picker`、`open-in-app`…，Node 进程）；**Client** `dsh-client-*`（浏览器侧，`ctx.connection`/`ctx.remote`）；**前端壳** `dsh-web-app`（bundle）/`dsh-web-frontend`（README 0 行 → **未确认**）。注意 `dsh-web` 是 web 搜索/抓取服务（`ctx.web`），**不是 web 前端**。

**传输层 Typert**（`dsh-typert-protocol` 是声明库，**不注册 Cordis 服务也不做 TS 分析**）：

```ts
class GoalService extends TypertRemoteService {
  @Remote async create(agentId: string, objective: string): Promise<GoalResult> { … }
}
```

`@RemoteScope(key)` 用于"receiver 来自 scoped Context"。取消感知方法把 `signal: AbortSignal` 声明为**最后一个 Host 参数**——signal 是 **descriptor 元数据而非 wire 参数**，由 Connection 提供给 Gateway、Gateway 注入。stream 方法 `@Remote({ mode: 'stream' })` 返回 `Iterable`/`AsyncIterable`/`RemoteStream<Out, In>`，`In` 声明 Client 可在**同一逻辑流**回发什么，方法经 `this.ctx.invocation.uplink<In>()` 读；`RemoteInvocation` 命名 `service`/`peer`（`PeerScope`，由 connection 层准入）/`signal`。unary 结果可返回 `Uint8Array`（含嵌套），生成 codec 的 `encode()`/`decode()`；纯 JSON 结果**直通不解析**。

`dsh-api-gateway` 是两端 RPC 端点：Host `ctx.typertGateway.invoke()`，Client `ctx.remote`，两者消费**同一份生成的 `InvocationDescriptor`**。`TypertGatewayError extends RemoteError`，`gateway/*` 码覆盖 dispatch/binding/providers/lookup/Context/arguments/codecs/uplink；`gateway/uplink-overflow` 表示 uplink 缓冲帧超过 `streamInboxBytes`，`gateway/protocol` 表示 `end` 之后还有 uplink 项。**明确限制**：uplink **无流控**（除有界 Host inbox）；**跨 carrier 世代不重放任何 uplink 项**——需续传的域必须自己在重开的请求里带确认游标。

**Client 模块系统**（`dsh-client-modules`）：声明 `dsh.client` 带 `platform: 'web'`、导出 `./client`、非基线模块请求列在 `dsh.client.external`；Host 半边扫描 enabled Loader entries 组合 boot graph、经 `/plugins` 服务每个 bundle。**lazy**：跑一个 bundle 只注册 factory，模块副作用在 materialization 时才跑，所以"没被用到的东西完全不执行"。失败策略很具体：combo `<script>` 加载失败**只重试一次**；加载成功但没注册行**永不重跑**（batch script 按序注册，重放会停在第一个重复注册上）；两种情况下每个仍缺的行再走自己的单资源 combo URL（"一次失败 batch 每个缺行最多 3 次请求"）。每行记录**最后一次 import 失败**（transport/registration/dependency cascade/factory execution），Web boot audit 逐项报告。HMR 把一个变化的行切到带版本号的单资源 combo URL。

**各 surface 入口**。**headless**：`dsh --profile headless "run the tests"`；settings `task`（缺省读 stdin）、`sessionId`（默认 `session-<uuid>`）、`json`（`false`）；退出 0 = 完成，1 = 中止/出错；`--json` 是**投影不是日志**，每个非终态字符串**截到 8 KiB**；`--session-id` 采纳被 cwd/ownership/preset 三重约束（跨 cwd、无 cwd 记录、subagent 或 fork、preset 本 profile 没组合的，全部拒绝）。**web**：`dsh --profile web`，启动打印带进程 token 的 URL，浏览器拿 signed cookie 后重定向到不带 token 的同目录；**不能绑定所有网络接口**。**acp**：`dsh --profile acp`，配置 `provider`/`model`/`sessionListPageSize: 100`；支持 `initialize`/`authenticate`/`session/list`/`session/resume`/`session/close`；**明确不支持**删除、fork、transcript replay、`session/load`、modes、commands、plans、terminals、客户端文件系统操作、elicitation；附加目录不支持，只一个主 workspace。**sdk**：`dsh-sdk-protocol` 是 JSON-RPC 2.0 + 换行分帧；3 个 client→server（`initialize`/`session/prompt`/`shutdown`），4 个 server→client（`session.event`/`session.status`/`subagent.started`/`subagent.finished`）；`serverInfo.name` 固定 `deepseek-harness-sdk-runtime`；**session 词汇是 wire 契约的一部分**。

**为什么 UI 要插件化**：`dsh-client-modules` 的 "Live plugin composition" 说明收益——页面通过 HMR 跟随 Host 的**完整模块图**；启用一个普通插件就是加一条 Loader entry，禁用就是移除 entry 并等异步效果结束再驱逐未用模块和样式；重新启用只加载一个实例带样式；其他贡献者与活跃 entry 还需要的共享模块**保持加载**。直接能力：**用户可在 Web 的 Plugins 页面装卸插件而不重载页面**——把插件系统从开发者便利变成产品功能。

**(c) 权衡**：Typert 生成期管线 ⇒ 需要 codegen 步骤，换来加一个 API 不用改三处、取消与 uplink 有类型约束。UI 插件化 ⇒ 62 个包、326k 行的维护成本，换来五表面共用一棵树、运行中可装卸。

**(d) MVP**：抄 Host/Client/传输三层分离（哪怕只有一个 surface）；抄 `@Remote` + 生成 descriptor 的思路（哪怕手写 descriptor 表）；抄 headless 的退出码约定与"`--json` 是投影不是日志"的自觉。简化用一个 HTTP JSON-RPC 端点 + 一个前端，不做 Typert、不做 client 模块系统。跳过 combo URL 重试代数、HMR、`dsh-acp`、gateway uplink 流、`dsh-host-directory-picker-{auto,browse,native}`、`dsh-typert-loader`。

## 13. 最小可用 harness（MVP 子集）

20 行 / **26 个包名**，按**依赖顺序**（前一个被后一个需要）。不是"最省"，是"再少跑不起来"：

| # | 包 | 为什么不能省 |
|---|---|---|
| 1 | `cordis` | Context/Service/Fiber/插件生命周期，一切的底座 |
| 2 | `schemastery` | 配置 schema；Cordis 的 `Config` 就是它 |
| 3 | `cordis-plugin-loader` | 从 YAML 装配树；否则只能手写 import |
| 4 | `cordis-plugin-timer` | 超时、退避、定时都依赖它 |
| 5 | `dsh-util-values` / `dsh-util-time` | 判等与时间基础工具 |
| 6 | `dsh-scope` | 每 agent 注册隔离；没有它多 agent 互相污染 |
| 7 | `dsh-llm` | adapter 注册 + `llm/stream` waterfall + `prepareCall` |
| 8 | `dsh-llm-deepseek-api-key` | 至少一个真实 provider，否则 loop 无目标 |
| 9 | `dsh-session` | 事件日志 + surface + `deriveMessages`（核心中的核心） |
| 10 | `dsh-session-projection` | 投影注册表；sandbox-policy 等硬依赖它 |
| 11 | `dsh-session-persistence-jsonl` | 落盘；没有它崩溃即全丢 |
| 12 | `dsh-session-checkpoint-policy` | 三屏障；没有它"落盘"仍可能丢活 |
| 13 | `dsh-system-prompt` | 段落装配；否则 prompt 只能硬编码 |
| 14 | `dsh-tools` | 工具注册 + 六段流水线 + schema 白名单 |
| 15 | `dsh-fs` + `dsh-fs-local` | 文件服务 seam + 本地实现 |
| 16 | `dsh-tool-fs` | `read`/`write`/`edit`（模型的手和眼） |
| 17 | `dsh-shell` + `dsh-subprocess` + `dsh-shell-env` + `dsh-bash-local` + `dsh-tool-bash` | 命令执行五件套。实测 `dsh-tool-bash` 的 peer 依赖还要求 `dsh-agent`、`dsh-llm`、`dsh-sandbox`、`dsh-sandbox-policy`、`dsh-system-prompt`、`dsh-user-approval`、`dsh-jobs`——**这就是"工具不是叶子"的真实代价**：一个 bash 工具把 agent、llm、沙箱、审批、jobs 全拖进来 |
| 18 | `dsh-agent` | `ctx.agents` 注册表（ACP/SDK 只依赖它） |
| 19 | `dsh-agent-loop` | 唯一 `Agent` 实现；没有它没有 turn |
| 20 | `dsh-token-meter` | 估算；压缩与占用显示的前提 |

强烈建议再加两个：`dsh-compaction-basic`（长任务必备，依赖 20）、`dsh-sandbox-policy` + `dsh-fs-sandbox`（最小安全基线，没有它 `workspace-write` 无法表达）。

**但这里有一个必须说清的陷阱**：上表 20 行其实是 **26 个包名**，而 DSH 用 `peerDependencies` 表达依赖，所以**真实可用集合是 peer 闭包**。实测把这 26 个种子沿 peer 依赖展开后是 **56 个包**，多出 30 个：`cordis-plugin-group`、`cordis-plugin-include`、`dsh-anonymous-user-id`、`dsh-app-boot`、`dsh-atomic-write`、`dsh-attachment`、`dsh-brand`、`dsh-commands`、`dsh-compaction`、`dsh-compaction-image-offload`、`dsh-credentials`、`dsh-deepseek-llm-api-extensions`、`dsh-home-paths`、`dsh-http-proxy`、`dsh-invariants`、`dsh-jobs`、`dsh-launch-environment`、`dsh-llm-deepseek`、`dsh-llm-retry`、`dsh-ptc-runtime`、`dsh-sandbox`、`dsh-sandbox-policy`、`dsh-session-persistence`、`dsh-storage`、`dsh-storage-domain`、`dsh-timeout`、`dsh-typert-protocol`、`dsh-user-approval`、`dsh-workspace`、`node-addon-require-builtin`。

原因很直白：**"工具不是叶子"**。`dsh-tool-bash` 的 peer 依赖直接要求 `dsh-agent`、`dsh-llm`、`dsh-sandbox`、`dsh-sandbox-policy`、`dsh-system-prompt`、`dsh-user-approval`、`dsh-jobs`；`dsh-tool-fs` 要求 `dsh-attachment`、`dsh-sandbox`、`dsh-user-approval`；`dsh-agent-loop` 要求 `dsh-invariants`、`dsh-session-persistence`。所以**你无法只装"文件工具"而不装沙箱与审批**——这个耦合是 DSH 刻意做的（工具是策略汇聚点），也解释了为什么它的组合配置看起来那么长。

对 MVP 的启示：**你可以少抄包，但抄不了这层耦合的语义**。自己写时，`read`/`write`/`bash` 三个工具会自然把"沙箱模式 + 审批 + 日志"拖进来——这不是 DSH 的冗余，而是这三个工具固有的依赖面。

参照：`dsh-sdk-minimal/cordis.patch.yml` 是官方给出的**完整独立最小树**（**不叠在 `dsh-base` 上**，实测 32 个 `- id:` 行），刻意排除 base/web/settings/credentials/telemetry/compaction/fs tools/workspace instructions/skills/jobs/subagents；其 `sandbox-policy` 配 `mode: danger-full-access`，`system-prompt` 配 `includeHarnessIdentity: false` + `includeRuntimeContext: false` + 从 `DSH_SYSTEM_PROMPT` 读 persona。这套配置就是"最小 harness 的官方参考实现"。

## 14. DSH 与多数 harness 不同的选择

按复制价值排序：

1. **模型可见历史是投影，不是日志本身**。`surfaceOp: 'append' | {op:'replace'}` 让压缩、图片卸载、插件改写全部**不删日志**。多数 harness 直接改 messages 数组，于是"压缩后无法审计""重试后历史分叉"无解。
2. **请求头/请求体分离且 header 有继承规则**。`request/header` 只记 config + tools、**不记 prompt**；prompt 变化走 `systemPromptUpdate: 'in-history'` 追加到缓存之后。直接决定 KV cache 命中率。
3. **重试在 durable step 边界且先落盘再退避**。`llm/retry` 在等待之前就进日志，所以"重试过的请求"和"原始请求"一样可重建；多数 harness 的 retry 是内存循环，崩溃后无从得知重试过几次。
4. **工具六段流水线 + guard 单调性**。拒绝**不可被后续 listener 翻回**，消除了"策略插件顺序决定安全性"这类漏洞。
5. **`next-step`/`next-turn` 双 inbox 且 inbox 持久化**（`agent/inbox/spliced` + `"inbox"` 投影）。"打断当前计划但保留待办"是**日志状态**不是内存状态。
6. **审批不带工具参数、只有一次性授权、`never` 在派发前确定性拒绝**。三条都是"宁可少功能也不在用户不知情时放权"。
7. **沙箱不可用即 fail closed**（`SANDBOX_UNAVAILABLE`），且区分 `full`/`partial` enforcement——承认 `partial`（Windows ACL、老 Landlock）比假装 `full` 诚实。
8. **fork seed 只到父最后一个已完成 turn，且子不能选自己的 LLM 路由**。为前缀复用放弃灵活性，方向正确的取舍。
9. **格式版本升级判据写成可执行规则**（"能解析不报错 ≠ 正确"、"新增普通事件不升版本"、"拿不准就升"）。多数项目没有这条规则，格式演化于是变成考古。
10. **UI 是插件树，用户可在运行中的 Web 里装卸**。把插件系统从"开发者便利"变成"产品能力"。
11. **`inject` 是门控而非可选依赖**，配合"行顺序不承载加载语义"——组合自由度的来源。
12. **`dsh-invariants`：每个包可自带 `./invariant` 伴随包，运行时校验自己的持久关系**，失败报 `InvariantError` 并归属到违规的包。把"不变量"从注释变成可执行代码。

## 15. 成本 / 复杂度现实检查

| 指标 | 数值（实测） |
|---|---|
| 包数 | **287**（`dsh-client*` 62，其中 `dsh-client-ui-*` 53） |
| `lib/` JS | **901 文件 / 602,305 行 / 36.8 MB**（client 326,140 行 / 25.0 MB；core 276,165 行 / 11.8 MB） |
| `.d.ts` | **2,026 文件 / 112,397 行 / 5.4 MB** |
| README（含中文） | **566 文件 / 48,316 行 / 5.4 MB** |
| 产物形态 | 901 个 `lib/*.js` 都是 rollup 打包产物（含 sourcemap 内联时体积会更大），**不是可读源码**；本文的 602,305 行是**产物行数**，源码行数**未确认** |

`lib/` JS 最大的包（KB）：`dsh-client-ui-sidebar-documentpreview` **14,102**、`dsh-client-ui-settings-account` **5,159**、`dsh-api-session-controller` 799、`dsh-client-ui-conversation` 701、`dsh-client-ui-sidebar-terminal` 690、`dsh-tool-cordis` 613、`dsh-client-ui-chat` 555、`dsh-client-ui-primitives` 518、`dsh-api-remotes` 517、`dsh-cordis-host-runner` 422、`dsh-client-ui-trajectory` 412、`dsh-subagent` 375、`dsh-tools` 368、`dsh-cordis-client-runner` 345。

**注意这个分布**：前两名都是 **UI 包**（文档预览 14 MB、账号设置 5 MB，合计占全部 JS 的 52%）。agent 核心（`dsh-tools` 368 KB + `dsh-subagent` 375 KB + `dsh-llm` 276 KB + `dsh-session` 210 KB + `dsh-app-boot` 209 KB + `dsh-agent-loop` 74 KB + `dsh-agent` 66 KB）合计约 **1.6 MB**，占全部 JS 的 **4%**。也就是说——**"agent 内核"其实不大，"产品"很大**：核心约 28 万行，UI 约 33 万行。

假设每周有效编码 20 小时、熟悉 TS/Node：

- **1 周**：能跑但不健壮。单 provider、单轮+工具循环、内存 messages 数组；3 个工具（read/write/bash）串行、无审批无沙箱、无日志无恢复无压缩。demo 级：20 轮后上下文爆掉，进程崩了全丢。
- **1 个月**：日常可用（最现实的 MVP 目标）。第 13 节那 26 个包（或其 peer 闭包 56 个）的简化版：事件日志 + surface 投影（可能只做 `append` 不做 `replace`）、JSONL 落盘 + 一个 checkpoint 屏障、六段流水线（可能只做 4 段）、`read/write/edit/bash`、双 inbox、两档沙箱 + 一次性审批、剪枝式压缩。长任务能跑几小时，崩溃能恢复。
- **3 个月**：接近 DSH 的结构完整性。加 `replace` 型 surface + 总结式压缩、provider 重试 + 落盘、`systemPromptUpdate: 'in-history'`、多 agent spawn、技能目录、MCP 客户端、一个 Web UI。可在小团队推广，并开始感受到 DSH 那些"看起来过度"的设计（invariants、格式版本、enforcement 分级）的价值。
- **1 年以上**才碰：五表面共用一棵树（`dsh-app-boot` + bundle/patch 体系）、client 模块系统 + HMR、四段格式迁移链 + 静态 catalog、Typert 生成期管线 + uplink 流、三平台 OS 沙箱、PTC 执行器、workflow 引擎。

**一句话结论**：抄"数据模型"和"边界"，不要抄"覆盖面"。DSH 里真正贵的不是代码量，是**它选择在哪些边界上较真**——surface 只遮蔽不删除、header 与 body 分离、重试先落盘、guard 单调、沙箱不可用即拒绝、fork 只到已完成 turn、格式升级有判据。这些每条只有几十行，但每条都需要先想清楚；而想清楚的成本远高于写代码的成本。

## 16. 未确认清单

| 项 | 状态 |
|---|---|
| `dsh-working-directory` | **包不存在**（287 个包中查无）；工作目录由 `SessionHeader.cwd` + `dsh-sandbox-policy.workspaceRoot` 承担，是否有独立包负责注入 → **未确认** |
| `bundle/base` README | 该路径不存在；本文用 `dsh-base` 包（`cordis.patch.yml` 529 行，已读） |
| `dsh-web-frontend` | README **0 行**；web 前端细节用 `dsh-web-app` 推断，具体打包方式**未确认** |
| `dsh-time-context` | 包存在，但未读其 README；order 与文本格式**未确认** |
| `dsh-hmr` | **存在**（完整树里），README 已读摘要；其 Cordis HMR 内部机制**未确认** |
| `dsh-plugin-manager` | **存在**（完整树里），README 已读摘要；`tool-plugin-manager` 的具体工具面**未确认** |
| `dsh-experimental-*` 系列 | 全部**存在**于完整树，但**不在**当前工作 profile 树；本文只读了 agent-team 两个包的 README，其余（voice-input、speech-to-text、auto-review）**未确认** |
| `dsh-experimental-schedule-bundle` | 存在，但**不在**当前 profile 树；`dsh-schedule` 是否默认可用**未确认** |
| `dsh-time-context` 之外的 runtime-context 贡献者 | `dsh-time-context`/`dsh-file-reference`/`dsh-tmux-context`/`dsh-launch-environment` 均存在，但各自 order 与文本格式**未确认** |
| 精确 LOC | `lib/index.js` 是 rollup 产物，本文的 602,305 行是**产物行数**不是源码行数；源码行数**未确认** |

*本文所有类型名、字段名、默认值均从 `lib/types/*.d.ts` 或 `README.md` 逐条读取；`未确认` 表示源中未找到，不代表不存在。*
