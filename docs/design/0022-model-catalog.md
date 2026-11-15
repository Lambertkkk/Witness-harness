# ADR 0022：同一 key 下全系列模型可选

> 状态：**已确认并实现**（2026-11-16）
> 触发：用户提出「切换模型功能优化一下，同一 api key 下的所有模型都可以选，例如可以选
> longcat 和 deepseek，选了 deepseek，还可以选择 v4.1 或者其他 deepseek 系列的模型」。
> 承接 [ADR 0002](0002-decisions.md)（D6 具体模型）/ [ADR 0004](0004-longcat-provider.md)（D26 双 provider）。
> 不改变 provider 能力表与事件日志契约。

## 问题

`/model` 只接受 `longcat` / `deepseek` 两个值，且 `switchProvider()` 硬编码写回
`preset.defaultModel`。结果：一个 `DEEPSEEK_API_KEY` 明明能调用
`deepseek-flash` / `deepseek-v4-pro` / `deepseek-chat` / `deepseek-reasoner`，
UI 里却**只能挑一个**；想换模型只能改 `.env` 里的 `HARNESS_MODEL` 重启。

关键事实：`src/llm/deepseek.ts` 把 `cfg.model` **原样透传**给 wire，
所以底层本来就没有限制 —— 缺的只是目录、解析和切换入口。

## 决策

| # | 决策 | 选定 |
|---|---|---|
| D69 | 选择粒度 | **模型 ID**（不是只选 provider）；`/model longcat` 仍保留为「切到该 provider 默认模型」的快捷方式 |
| D70 | 目录来源 | **内置目录 + `GET /models` 动态发现**；两者合并去重，内置项带说明 |
| D71 | 新模型兼容 | **任意合法 ID 直接透传**，不必改代码 / 不必等发版 |
| D72 | key 归属 | 同 provider 换模型**只改 model**，保留当前 key 与 baseURL；跨 provider 才重读另一把 key |
| D73 | 发现失败 | 静默返回空列表并提示；**绝不阻塞**手动 `/model <id>` |
| D74 | 输入安全 | ID 长度 ≤128、拒绝控制字符 / 空白 / `<>` 引号，避免脏 wire |

## 实现

新增 `src/core/models.ts`（单一数据源）：

- `CATALOG`：DeepSeek 四个官方 ID + LongCat-2.5，带中文说明与 provider 归属；
  `deepseek-flash` 就是 D6 里确认的 **V4.1-Flash-1017**，`deepseek-v4-flash` 已退役。
- `resolveModel()`：provider 关键字（`deepseek` / `ds` / `longcat` / `lc` / `龙猫`）
  → 默认模型；友好别名（`v4.1` / `flash` / `pro` / `chat` / `reasoner`）
  → 官方 ID；其余**原样返回**并按前缀推断 provider。
- `fetchModels(baseURL, apiKey)`：`GET /models`，4s 超时，解析 `data[]` 或 `models[]`，
  任何失败返回 `[]`。用**当前这把 key**，因此列出的就是这把 key 能用的模型。
- `validModelId()`：wire 安全校验。

`switchProvider(cfg, next, model?)` 增加可选模型参数；**同 provider 走快路径**
`{ ...cfg, model }`，绝不重读环境。这条修掉一个真实缺陷：原实现即使同 provider
也从 env 重取 key、把自定义 `baseURL` 重置成公网端点，会丢掉 overrides / CI mock。

CLI：

- `/model` → 平铺清单，按 provider 分组，标注 `PROVIDERS[x].keyEnv` 与 `← 当前`；
- `/model <id>` → 选任意模型，同时刷新 Renderer 头部（model / provider / contextWindow）；
- `/models` → 服务端刷新，新增 ID 标为「服务端发现」并立即可选；
- `--model <id>` → 启动时直接指定；
- `/help` 与 `/status` 已同步。

### 刻意不做

- **不按模型改能力表**：`supportsWebTools` / `supportsReasoningEffort` 仍按 provider。
  某些模型不支持图片或服务端工具，服务端会自己报错 —— 不预先猜测而误伤新模型。
- **不缓存发现结果到磁盘**：key/端点可能在会话间变化，缓存反而过时。
- **不校验 ID 是否存在**：官网新增模型当天即可用，不需要改代码。
- **不做交互式箭头选择器**：与 ADR 0020 的 HITL 冲突且增加状态机复杂度，纯命令更可脚本化。

## 测试

`models.test.ts`（11 条）：目录完整性、别名解析、任意 ID 透传、provider 推断、
ID 安全校验、同 provider 保留 key/端点、跨 provider 不串 key、
`GET /models` 解析 / 去重 / 失败降级。

`interactive.test.ts` +6：真实 CLI 子进程验证清单、同系列切换、别名、跨 provider、
非法 ID、**mock `/models` 发现新 ID 并成功选中**。

`pnpm check` / `pnpm build` 通过；`pnpm test` **182/182** 通过。

## 仍待讨论（不擅自定）

- 是否把 `deepseek-v4-pro` 的「仅文本」写进能力表，即在选它时自动撤掉文件/图片工具。
- `GET /models` 是否每次启动后台静默刷新（当前需显式 `/models`，避免启动变慢）。
- 是否给每个模型单独记一份 usage / 价格（`usage.ts` 已含 v4-pro 单价）。
- LongCat 官方新增模型后是否需要同样的别名表。
