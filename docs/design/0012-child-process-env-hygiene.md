# ADR 0012：子进程环境净化与输出遮罩

> 状态：**已确认并实现**（2026-11-14，安全漏洞修复）
> 触发：技术合伙人评审指出「`run_script` 复用 Bash 审批，可能窃取环境变量」。
> 原则：影响使用效果的决策先问用户；安全漏洞本身直接修。

## 问题（实测确认，非推测）

`loadConfig` 用 `loadDotenv` 把安装根 `.env` 的 `DEEPSEEK_API_KEY` /
`LONGCAT_API_KEY` 注入 `process.env`。而：

- `run_script` 的 `spawn` **没有传 `env` 字段** → Node 默认全量继承 `process.env`；
- `bash` 的 `spawn` 显式 `env: { ...process.env, ... }`。

于是模型生成的任何脚本、或任何 bash 命令，都能 `console.log(process.env)`
把真实 API key 读出来，且输出会直接回灌模型上下文。

探针实测（用 canary，不打印真实密钥）：

```
修复前 run_script: CANARY=LEAKED-CANARY-12345, KEY_PRESENT=true
修复前 bash:       CANARY=LEAKED-CANARY-12345
修复后 run_script: CANARY=MISSING,            KEY_PRESENT=false
修复后 bash:       变量未定义（cmd.exe 原样回显）
```

**这是全篇评审里唯一指向当前代码、且真实可利用的缺陷。** 其余章节均为
「若将来做 X，需注意 Y」的演进建议，见文末裁定。

## 用户决策

| # | 决策 | 选定 |
|---|---|---|
| D38 | 净化力度 | **黑名单剥密钥**：保留用户正常环境（PATH/HOME/工具链），只剥凭据 |
| D39 | 纵深防御 | **要**：工具输出回灌模型前遮罩形似密钥的字符串 |

**为什么不用评审建议的严格白名单**：白名单 `{PATH, TEMP, SYSTEMROOT}` 会让
`git`（读 HOME/.gitconfig）、`pnpm`（读用户级配置）、Python venv、代理变量等
全部失效，破坏真实工作流。实测黑名单方案下 `git --version` / `node --version`
/ `pnpm --version` 全部正常。

## 实现（`src/tools/env.ts`）

### 第一道：子进程环境净化

`cleanChildEnv(extra?)` 逐项过滤 `process.env`：

- **变量名黑名单**（大小写不敏感）：`*_API_KEY` / `*_SECRET` / `*_TOKEN` /
  `*_PASSWORD` / `*_CREDENTIALS` / `*_PRIVATE_KEY` / `*_ACCESS_KEY`，
  以及 `AWS_*` / `SSH_*` / `GITHUB_TOKEN` / `GH_TOKEN` / `NPM_TOKEN` /
  `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `DEEPSEEK_API_KEY` /
  `LONGCAT_API_KEY` / `HARNESS_API_KEY` 等。
- **变量值兜底**：即使变量名无害，只要值形似凭据（`sk-…`、`ak_…`、
  `ghp_…`、`xox?-…`、`-----BEGIN PRIVATE KEY-----`、JWT 三段式）也丢弃。
- 接入点：`run_script` 的两次 `spawn`（含 `py` fallback 重试）、`bash` 的 `spawn`。

### 第二道：输出遮罩

`redactSecrets(text)` 把上述凭据形状替换为 `[REDACTED]`。接入点：

- `run_script`：error / close 两条出口的最终输出；
- `bash`：error / close 的最终输出，**以及** `ctx.onUpdate?.()` 的流式片段
  （stdout > 5000 字符时推送给 TUI 的那部分，否则会绕过遮罩）。

遮罩是 best-effort 的模式匹配，不是加密边界；它防的是「意外打印进模型上下文」，
不是「恶意程序刻意编码外传」——后者需要 OS 级沙箱（见下）。

## 测试

- `cleanChildEnv` 剥名称黑名单、保留 PATH 与无害变量；
- `cleanChildEnv` 按值兜底剥掉「名字无害但值像密钥」的变量；
- `redactSecrets` 遮罩 `sk-` / `ak_` 形状、普通文本不变；
- 回归：`run_script` 读不到 canary 变量。

91/91 测试通过；实测工具链（git/node/pnpm）无回归。

## 对整份评审的逐条裁定（存档，避免后续误读）

| 评审章节 | 性质 | 裁定 |
|---|---|---|
| 三.2 环境变量净化 | **真漏洞** | ✅ 本次修复（但用黑名单，非其建议的严格白名单） |
| 一 Event Tree / `parent_id` / 影子 Git 工作区 | Fork/Rollback/Subagent 的**前提架构** | ⚠️ 需求未到；工程量巨大，且「对话与文件系统失步」的观察正确，已记入待办 |
| 一 `tool/progress` / `workspace/diff` 事件 | 长任务 TUI 手感 | ⚠️ bash 已有 `onUpdate` 流式输出；`workspace/diff` 可做但未到痛点 |
| 二 三明治 Prompt / 双水位压缩 / XML 摘要 | 上下文工程 | ⚠️ 前提是做「LLM 摘要压缩」，而用户 ADR 0010 **明确没选这一层**。且我方 `systemPrompt` 构造时缓存一次，KV 前缀本就稳定 |
| 三.1 跨进程 `mkdir` 原子锁 + 租约 | 多进程/Subagent | ⚠️ 当前单进程内 `pathlock` 已足够；跨进程锁是引入多进程后的事 |
| 三.2 Windows Job Objects / `sandbox-exec` | OS 级沙箱 | ⚠️ 方向正确，但属 v2「真沙箱」，路线图已标 1 年以上 |
| 四 Subagent 纯函数式 Task Worker | 多智能体 | ⚠️ 设计得很好，但用户路线图里排在 v1 |
| 五 MCP Server > Web UI > ACP | 分发策略 | ⚠️ 产品方向决策，需用户定 |
| 六 eval / workflow-as-code | 产品差异化 | ⚠️ 想法好，非当前痛点 |

## 仍待讨论（不擅自定）

- 是否升级为严格白名单 / OS 级沙箱（Job Objects、sandbox-exec、unshare）。
- 是否把 `redactSecrets` 也应用到 `read_file`（模型可能读到含密钥的 `.env`）——
  当前刻意没做，因为那会改变用户主动读取文件的语义。
- 遮罩是否会误伤形似 `sk-` 的正常标识符（目前未见，需真实语料验证）。
