# llm-harness

我自己的 agent harness，从 0 手写。TypeScript + Node 22 + DeepSeek API，先只做一个 CLI。

> **设计原则**：凡是影响使用效果的决策都先讨论确认，见 [docs/design/0001-decisions.md](docs/design/0001-decisions.md) 与 [0002-decisions.md](docs/design/0002-decisions.md)。

## 快速开始

```bash
# 1. 填 API key（.env 已在 .gitignore 中，不会提交）
cp .env.example .env
#    编辑 .env，填入 DEEPSEEK_API_KEY=sk-...

# 2. 交互式运行
pnpm dev

# 3. 一次性任务
pnpm dev "给这个项目加一个 --version 输出"

# 4. headless（JSONL 事件流，可管道 / eval 回放）
pnpm dev --json "列出 src 下的文件" | jq -c 'select(.type=="tool_end")'

# 5. 恢复会话
pnpm dev --sessions          # 列出历史会话
pnpm dev --resume <id> "继续上次没做完的部分"
```

构建 / 检查 / 测试：

```bash
pnpm run build     # tsc -> dist/
pnpm run check     # tsc --noEmit
pnpm test          # vitest（19 个测试，不需要 API key）
```

## 第一期的形态

| 项 | 值 |
|---|---|
| 模型 | `deepseek-flash`（V4.1-Flash-1017，1M 上下文） |
| 工具 | 10 个硬编码：read/write/edit/bash/glob/grep/list_dir/todo_write/web_search/web_fetch |
| 权限 | `workspace-write` 三态 allow/ask/deny；敏感 bash 才问；静默 ≠ 批准 |
| 输出 | 交互 TUI（思维链折叠）+ `--json` headless |
| 会话 | append-only JSONL 事件日志 + 投影；`--resume` / 崩溃恢复 / eval 回放 |
| 压缩 | 动态阈值 + 结果落盘 + 老结果头尾裁剪（暂不做 LLM 摘要） |
| 项目约定 | 启动读 `AGENTS.md` / `HARNESS.md`，压缩后重注入 |
| 死循环 | SHA-256 滑窗 10/5（抄 crush） |

## 目录

```
src/
  core/
    types.ts        核心契约（事件 / 消息 / 工具 / 配置）
    config.ts       环境 + .env -> Config
    session.ts      事件日志 + deriveMessages() 投影（含 reasoning_content 原样回传）
    prompt.ts       system prompt 装配（稳定前缀在前，运行时信息在后）
    compression.ts  两层压缩 + 死循环检测
    loop.ts         AgentLoop：turn/step + 双队列 + 工具并发 + 崩溃恢复
  llm/deepseek.ts   DeepSeek 流式 adapter（thinking + reasoning_content）
  tools/            10 个工具 + 路径约束 + 结果落盘/裁剪 + bash 分类
  cli.ts            交互 TUI / --json / --print / --resume / --sessions
test/core.test.ts   19 个单元测试（不需要 API key）
docs/
  design/0001,0002-decisions.md   已确认决策
  ARCHITECTURE-AND-ROADMAP.md     总架构与路线
  HARNESS-COMPARISON-AND-STACK.md 六个 harness 横向对比
  research/                       三份证据调研
```

## 当前状态

- ✅ 骨架、核心契约、事件日志、投影、LLM adapter、10 个工具、权限、压缩、死循环检测、AgentLoop、CLI
- ✅ `pnpm test` 19/19、`pnpm run check`、`pnpm run build` 全部通过
- ⏳ **唯一待办**：填入 `DEEPSEEK_API_KEY` 后做一次真实 API 连通性验证，然后跑端到端验收（30 轮不崩 / `--resume` / JSONL 可回放）

## 已知小问题

- pnpm 12 会打印 `ERR_PNPM_IGNORED_BUILDS`（esbuild 构建脚本策略）。预编译二进制已就位，`tsx` / `vitest` / `tsc` 实测可用，不阻塞使用。

## 后续决策（到对应阶段前再讨论）

交互按键布局 / `--json` 字段版本 / `AGENTS.md` 多文件合并规则 / resume 的 CLI 形态 / 压缩后重注入内容 / 多 provider / MCP / ACP / Web / 跨会话记忆 / 插件系统。
