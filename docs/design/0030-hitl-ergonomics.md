# ADR 0030：HITL 审批的粒度、中止与反馈

> 状态：**已确认并实现**（2026-11-20）
> 第四份第三方评审，全部关于审批交互。逐条核实后：4 条属实并已修，
> **1 条部分失实**（评审说"没有中止通道"，实际 `cancel` 已在词汇表里，
> 只是没真正生效）。

## 一、`[a] always` 的精确字符串陷阱（属实）

原签名是 `name\0reason`，而 `reason` 是**完整命令文本**：

```ts
signature(name, reason) { return `${name}\0${reason}`; }
```

于是放行 `git push origin feat-1` 后，`git push origin feat-2` **仍然弹窗**。
用户会认为「我刚选的 always 是假的」——这就是审批疲劳。

**修法**：新增 `approvalScope()`，按**主程序 + 子命令**取键：

| 命令 | 旧键 | 新键 |
|---|---|---|
| `git push origin feat-1` | 完整文本 | `git push` |
| `git push origin feat-2` | 完整文本（不同！） | `git push` |
| `git commit -m 'x'` | 完整文本 | `git commit` |
| `rm -rf build` | 完整文本 | `rm` |

要点：
- `git status` 与 `git push` **必须分开**（前者无害，后者不是），所以不能只按主程序名
- `git -C repo push` 要跳过 flag 仍归到 `git`
- 放宽容量的同时，`SENSITIVE` 检查**独立存在**，不会因为键变宽而放行危险命令

## 二、拒绝时无法带原因（属实）

原来工具只回一句 `用户拒绝了此次命令执行。`，模型不知道原因，于是
`rm -rf` → 被拒 → `rm -r` → 被拒 → 写脚本删 → 又被拒。三轮全废。

**修法**：`askApproval` 返回结构化 `ApprovalAnswer { decision, feedback? }`。
审批时**任何非预设词的自由文本**都当作反馈，原样回给模型：

```
用户拒绝了此次命令执行，并给出了明确指示：不要删，改成移到 .bak 目录
请按这个指示调整方案，不要重复原来的做法。
```

顺手把 `ToolContext.askApproval` 的返回类型从 `boolean` 改掉——`boolean`
本身就丢失了「取消」和「原因」两种信息，是这两个缺陷的共同根源。

## 三、`cancel` 有词汇但不生效（评审部分失实）

评审说「没有中止通道」。**核实后不准确**：`c` 已在 cli.ts 的映射里，
`ApprovalDecision` 也包含 `cancel`，日志会记。

但评审的**核心判断是对的**：它返回 `false`，等同普通拒绝，模型继续换招。

**修法**：`RunInput` 增加 `requestAbort?: () => void`（loop 只拿到只读的
`signal`，无法自己 abort），`cancel` 时调用它真正中止整个 run，并给模型
一条明确的「已中止，不要再试」。

`refusalResult()` 据此区分三种结果：

| decision | 回给模型 |
|---|---|
| `cancel` | 用户中止了整个任务 → **不要再继续尝试** |
| `decline` + feedback | 拒绝 + 用户原话 |
| `decline` | 纯拒绝（保持原文案） |

## 四、组合命令过度敏感（属实，但修法与评审建议不同）

`cd src && node build.js` 会弹窗，而单独 `node build.js` 直接放行。

评审建议把 `cd`/`echo` 加进「无害段」白名单。**我没这么做**，因为查代码发现
根因更简单：非组合命令的最后是 `return "allow"`——**只要不含 SENSITIVE 就放行**；
而组合命令额外要求**每一段都 READ_ONLY**。两条路径的判定标准不一致才是问题。

**修法**：让组合命令遵循同一规则——不含敏感段即放行。这样：

- `cd src && node build.js` → allow
- `cd src && rm -rf dist` → ask（`rm` 命中 SENSITIVE）
- `echo hi && git push` → ask

比白名单更不易漏（白名单永远补不全，而「与单命令一致」是结构性的）。

## 五、PTC 脚本预览只有 120 字符（属实）

```ts
`...：${a.code.slice(0, 120)}`
```

后面 90% 的代码用户看不到，按 y 等于**盲签**，安全确认失去意义。

**修法**：完整展示，上限放宽到 2000 字符；超出时**明确告知**还有多少字符未显示，
而不是无声截断。

## 六、TUI 呈现

`renderConfirm` 增加 `[c] cancel`，并加一行极短提示 `或直接输入修改要求`
——这是唯一无法由布局自解释的信息（用户不会想到能打字），其余靠
`[y]`/`[n]`/`[a]`/`[c]` 本身表达，不额外堆说明文字。

## 验证

- 全量 **295 passed / 2 skipped**（新增 `approval.test.ts` 18 条 + 2 条端到端）
- 端到端验证了两件事：反馈文字**真的进了模型的 tool 消息**；`cancel`
  在事件日志里记为 `cancel` 而非 `decline`
- `tsc` 与 `build` 干净

### 写测试时踩到的坑

两条端到端测试最初**根本没触发审批**——默认 `permissionMode` 是
`danger-full-access`（直接 allow），而 mock 用的 `node -e "console.log(...)"`
在 `workspace-write` 下也不含 SENSITIVE，同样直接放行。必须专门加一个
`rm -rf temp_cache` 的场景才能测到审批路径。

## 仍待讨论

- `approvalScope` 对 `python script.py` 只到 `python`：放行一次就等于放行所
  有 Python 脚本。要不要细化到脚本名？
- 自由文本反馈目前**一律**当作拒绝。如果用户想「同意但附加条件」
  （如「可以，但别动 dist/」），现在无法表达——要不要加 `[y]` + 备注？
- `cancel` 只中止当前 run，不影响会话。要不要同时回滚本轮的 workspace 快照？
