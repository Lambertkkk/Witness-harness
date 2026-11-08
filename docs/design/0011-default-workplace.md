# ADR 0011：默认工作区 + 临时文件治理

> 状态：**已确认并实现**（2026-11-08 与用户讨论）
> 承接 ADR 0010（长期记忆）。原则不变：影响使用效果的决策先问用户。

## 需求

用户提出两件事：

1. 把 witness 的默认工作目录设为 `C:\Users\liangyuan\code\wwitness-workplace`；
2. 「要记得清理临时文件」。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D36 | 默认目录语义 | **固定工作区**：无论从哪启动都在该目录干活；临时换用 `witness --cwd <路径>` |
| D37 | 清理范围 | **只清运行时垃圾**：删 `.test.txt`、`.harness/scripts/*.cjs`、空 `.work/`；**会话日志全部保留**、3 个 `.py` 示例保留 |

## 现状分析（动手前查清的事实）

- `witness.cmd` 只是 `node tsx cli.ts %*`，**没有 cd** → `process.cwd()` = 启动目录。
- `loadConfig` 原先：`cwd = process.cwd()`，`workspaceRoot = HARNESS_WORKSPACE ?? cwd`。
- `.env` / `AGENTS.md` / `sessionsDir` 全都挂在 `cwd` 上 → 改默认目录会**连带改变这些落点**，
  这是必须说清的副作用。
- 遗留物扫描结果分三类：

| 类别 | 文件 | 处置 |
|---|---|---|
| 运行时垃圾 | `.harness/scripts/*.cjs`（run_script 每次写、从不删）、空 `.work/` | ✅ 删 |
| 测试残留 | `.test.txt`（内容 `test123`，无任何代码/文档引用） | ✅ 删（`git rm`） |
| **用户数据** | `.harness/sessions/*.jsonl`（55 个）、`mcp.json`、`skills/code-review.md`、`quicksort.py` 等 3 个示例 | ⛔ **保留** |

会话日志是 `--resume` 的历史，删了会丢数据 —— 明确不碰。

## 实现约束

### 默认工作区（D36）

`loadConfig` 的 cwd 解析优先级（**这是本次最关键的设计**）：

```
--cwd / overrides.cwd  >  HARNESS_CWD  >  HARNESS_DEFAULT_CWD (.env)  >  process.cwd()
```

- 默认值写在**安装根 `.env`**（`HARNESS_DEFAULT_CWD`），该文件被 gitignore，
  个人路径不进仓库；`.env.example` 里有注释模板。
- `HARNESS_CWD` 优先级更高，专门给 **CLI 子进程测试**钉死临时目录，
  避免开发者的默认 workplace 污染测试。所有子进程测试都显式设了它。
- 第二个 `.env` 改为从**解析后的 cwd** 读取（per-workplace 覆盖），
  而不是进程启动目录。
- `HARNESS_WORKSPACE` 仍可让 `workspaceRoot` 与 `cwd` 解耦（原有能力保留）。
- 新增 `--cwd <path>` CLI 选项，临时改目录不改配置。
- **`witness.cmd` 不动**：由代码兜底，任何启动方式（`pnpm dev` / 全局命令 / 子进程）都生效。

### 临时文件治理（D37）

根治而非只删一次：`run_script` 现在在**所有出口**（成功 / error / close / 超时强杀）
调用 `cleanup()` 删除自己的临时脚本。超时路径额外加 `setTimeout(cleanup, 1000).unref()`
兜底，防止强杀后 `close` 不触发导致残留。`cleanup` 是 best-effort，不影响工具结果。

### 新建文件可见性（复审跟进，不自动删）

报告指出模型可能用 `write_file` 在工作区留下一性脚本且无回收。核实后：
`run_script` 的临时脚本已根治，但 **`write_file` 新建的普通文件确实没有跟踪**。

处理（**只做可见性，绝不自动删除**）：

- `ToolContext.onFileCreated` 回调：`write_file` 仅在**文件原本不存在**时上报；
  覆写不报；`.harness/` 下的 harness 自身运行时数据（sessions/scripts/spill）排除。
- `AgentLoop` 在一次 run 内汇总，`agent_end` 前 emit `files_created` 事件
  （成功与异常两条出口都发）。
- TUI 打印一行中性汇总「⚑ 本轮新建 N 个文件（未自动清理）：…」；
  `--json` 输出该事件便于审计；`--print` 保持安静。
- **不引入 `delete_file`、不自动删任何用户/工作区文件**——自动删除风险远大于收益。

### 提示词与工具集对齐（bug 修复）

LongCat 的 `supportsWebTools=false`（无 `web_search`/`web_fetch`），但 system prompt
原先无条件写着「用 web_search / web_fetch 查证」→ 指向不存在的工具。现按能力条件化：
无 web 工具时改为「如实告知用户需要查证，或用 bash 在本地确认；不要为此编写联网爬虫脚本」。

### 不改变

- 事件日志 / `--json` / `--print` 输出格式不变。
- 会话日志、MCP 配置、skills、项目示例文件全部保留。
- 工具数量与 system prompt 结构不变。

## 测试

- cwd 优先级链 4 条：`HARNESS_DEFAULT_CWD` 胜 `process.cwd()`、`HARNESS_CWD` 覆盖它、
  `--cwd` 覆盖全部、`HARNESS_WORKSPACE` 解耦。
- `run_script` 执行后 `.harness/scripts/` 不残留本次脚本（预置一个 `stale.cjs` 作对照）。
- 所有 CLI 子进程测试显式设 `HARNESS_CWD`，保证开发者 `.env` 不泄漏。

## 仍待讨论

- 旧会话日志的自动归档 / 保留策略（当前 `/cleanup` 按 30 天删，本次未动）。
- `.harness/scripts/` 空目录是否要在无文件时移除（目前留空，无害）。
- 默认 workplace 是否要自动初始化 `.env` / `AGENTS.md` 模板（当前只建目录）。
