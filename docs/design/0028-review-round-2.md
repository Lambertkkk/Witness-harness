# ADR 0028：评审第二轮——我错了一条，新增五处修复

> 状态：**已确认并实现**（2026-11-20）
> 第二份第三方评审。这次对方给了可复现的代码论证，我逐条验证后
> **推翻了自己在 [ADR 0026](0026-review-fixes.md) 里的一处判断**。

## 一、我错了：`surface/replace` 时间线确实倒置

ADR 0026 里我写"评审误读了代码"，理由是 `deriveMessages()` 按 seq 顺序遍历。
**这个理由不成立**，因为我混淆了两个 seq：

- `startSeq..endSeq` 是**被遮蔽区间**的位置；
- 事件**自身**的 `seq` 在日志末尾（append-only）。

遍历到 2~4 时被 mask 过滤，遍历到 5~6 输出第二轮，**遍历到末尾的 7 才输出摘要**。
模型看到的顺序是：`[第二轮] → [第一轮摘要]`。

**实测**（`test/surface.test.ts`，3 条，在旧代码上全红）：

```
["User msg 2", "Assistant 2", "[此前对话的摘要]\nSummary of Turn 1"]
```

**修法**：遍历到 `startSeq` 时就把摘要插进去，并在遇到事件本身时跳过（用
`emittedMasks` 记账）。这样摘要落在**它替换的位置**，而不是日志末尾。

这是我的判断失误，不是表述问题。评审在这条上完全正确。

## 二、`onResize` 的克隆残影

ADR 0027 的 resize 处理顺序错了：先把 `aboveRows` 归零，再 `\r\x1b[J`。
归零之后画家认为上方什么都没画过，于是**在残留旧帧的下方整块重画**——拖一次
窗口就多一份重影。

**修法**：先用**旧几何**回退并擦除（`\x1b[NA` + `\r\x1b[J`），再归零、再重画。

## 三、Windows 命令行引号（实测确认）

`spawn("cmd.exe", ["/d","/s","/c", cmd])` 会让 Node 对 argv 自行转义，含引号的
命令被搞坏。**实测**：

| 命令 | 旧实现 | `shell: true` |
|---|---|---|
| `node -e "console.log(1+1)"` | **空输出，exit 0** | `2` |
| `node -e "console.log('hi')"` | **空输出，exit 0** | `hi` |
| `echo "hello" && echo "world"` | 正常 | 正常 |

失败是**静默的**（退出码 0、无 stderr），所以只有端到端测试能抓到。改为
`shell: true` 让 cmd 自己解析命令行。

## 四、`CHCP=65001` 环境变量完全无效

`chcp` 是**命令**，不是环境变量；而且 cmd 对管道输出**不做转码**。

**实测**（干净 `node` 进程，非 vitest）：

| 配置 | 原始字节 | UTF-8 解码 |
|---|---|---|
| 无 env | `d6d0cec4b2e2cad4` | `���Ĳ���`（含 U+FFFD） |
| `CHCP=65001` | `d6d0cec4b2e2cad4` | 同上 |
| `chcp 65001 && echo` | `d6d0cec4b2e2cad4` | 同上 |

字节完全没变。系统代码页是 **936**。所以写死的 `toString("utf8")` 必然乱码。

**修法**：缓冲原始字节，UTF-8 合法就用，出现 U+FFFD 则回退 `TextDecoder("gbk")`。

> **测试上的坑**：这条**不能**用端到端测试验证。代码页是进程级全局可变状态，
> 同一个 `echo 中文` 在普通 `node` 里是 GBK、在 vitest worker 里却是 UTF-8。
> 我一开始写了端到端断言，结果它在**旧代码上也能通过**——假测试。
> 改为把 `decodeWindowsOutput()` 提成纯函数直接测，并已验证旧实现（恒 UTF-8）
> 在该测试上产出 `\ufffd\ufffd\ufffdĲ...` 而失败。

## 五、MCP 请求超时 10s → 60s（可配置）

`10_000` 写死。接爬虫、数据库长查询这类 MCP 会被拦腰斩断。改为
`HARNESS_MCP_TIMEOUT_MS`，默认 60s，非法值回退默认而不是关掉看门狗。

## 六、子 Agent 的 token 消耗不进账

子 Agent 跑自己的 `AgentLoop`，有自己的 `UsageTracker`，**从未汇总给父级**，
于是 `/status` 的账单系统性偏低。

**修法**：`SubagentReport.usage` 带上子级快照，经工具 `details.subagentUsage`
回传，父循环 `this.usage.merge()` 折入。

## 验证

- 全量 **231/231**（新增 3 个测试文件：`surface` 3 条、`bash-win` 8 条、
  `usage-mcp` 6 条），`tsc` 与 `build` 干净
- `surface` 的 3 条已确认在旧代码上**全部失败**
- `bash-win` 的引号回归已确认在旧代码上**失败**

## 仍待讨论

- `looksUnfinished()` 仍是启发式（ADR 0027）。要不要让模型输出结构化
  `continue: true`？
- 是否需要真正把 `chcp 65001` 注入命令行（`chcp 65001 >nul & <cmd>`）来统一
  UTF-8，而不是靠解码回退？回退方案更省事，但对**混合编码**输出不够精确。
