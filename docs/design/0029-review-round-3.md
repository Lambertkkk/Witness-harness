# ADR 0029：评审第三轮——两个真 bug、一处自伤、三项能力补强

> 状态：**已确认并实现**（2026-11-20）
> 第三份第三方评审。这一轮指出了**一个我自己刚引入的性能 bug** 和一个
> **真实的路径逃逸漏洞**，两条都已实测确认。

## 一、我上一轮改出的 O(N²)，实测 676 倍

ADR 0028 为了修 GBK 解码，我写成了：

```ts
child.stdout?.on("data", (d) => {
  outChunks.push(d);
  stdout = decode(Buffer.concat(outChunks));   // 每来一块就全量拼 + 全量解码
});
```

评审说这是 O(N²)。**实测**（10MB / 1200 块）：

| 写法 | 耗时 |
|---|---|
| 每块 concat + decode | **5118 ms** |
| close 时一次性 decode | **7.6 ms** |

**676 倍**，而且全程占着事件循环——跑个 `pnpm test` 界面就假死。这是我上一轮
引入的，评审抓得准。

**修法**：`data` 回调只 `push` 并累加字节数；`onUpdate` 只解码尾窗 2KB；
整块解码只在 `close` 做一次。

## 二、`confinePath` 的软链接逃逸（安全漏洞）

原实现只在目标**已存在**时才 `realpathSync`：

```ts
if (existsSync(abs)) canonical = realpathSync(abs);   // 不存在就跳过
```

于是 `workspace/link/new.txt`（`link` 指向工作区外）：
文件不存在 → 跳过 realpath → 前缀检查通过 → **真的写到工作区外**。

**实测确认**，不只是理论：

```
× REGRESSION: a not-yet-existing file under a symlinked dir is rejected
× REGRESSION: does not actually write outside the workspace
```

**修法**：`canonicalizeNearest()` —— 向上找到**最近的已存在祖先**做 realpath，
再把剩余路径拼回去。修复后两条转绿，旧代码下仍红。

## 三、首轮早夭：`usedToolsThisRun` 挡掉了最该救的场景

ADR 0027 的 nudge 守卫是 `usedToolsThisRun && looksUnfinished(...)`。
但最坏的情况恰好在**第 1 轮**：模型对复杂需求回一段「好的，接下来我将创建 3 个
模块…」而不发工具。此时一个工具都没跑过，`usedToolsThisRun` 为 false，
**直接判定完成**。

`looksUnfinished()` 本身已经能区分寒暄和收尾，这个前置条件只损失覆盖面。
**去掉它**，并删除已成死代码的变量。

## 四、`/undo` 的输出被 `/exit` 吞掉（readline 不等 async）

`rl.on("line", async ...)` 的 listener **readline 不会 await**。管道输入
`printf '/undo\n/exit\n'` 时，`/undo` 里的 `await undoLastTurn()` 还没写完，
`/exit` 已经 `rl.close()` 退出，用户什么也看不到。

**修法**：行队列串行化。但这里有个必须踩对的坑——**不能无脑排队**：

- 待确认的 HITL 输入、运行中的纠偏消息，必须**插队立即处理**；
- 它们是在 `runOnce` 执行**期间**被消费的，排队会死锁（队列在等这次 run，
  而这次 run 在等这一行）。

第一版我没做这个区分，结果 5 条审批测试全部超时（130s）。加上
`pendingConfirm || running` 的快速通道后，24/24 通过，耗时降到 48s。

## 五、`edit_file` 三级降级匹配

严格 `indexOf` 遇到行尾空格、CRLF/LF、缩进漂移就失败，模型得整份重读。

**三级降级**，每一级都必须**唯一命中**：

| 级别 | 归一化 |
|---|---|
| 0 | 精确 |
| 1 | 忽略行尾空格/制表符 |
| 2 | 再加忽略 `\r`（CRLF vs LF） |
| 3 | 再加忽略首尾缩进 |

**不唯一就报错，绝不猜**——改错位置比让模型重读一次糟得多。成功时结果里注明
「已按 X 归一化匹配」。

实现上有个细节：`\r` 必须留给第 2 级，第 1 级用 `trimEnd()` 会把它一起吃掉，
导致第 2 级成为死代码（测试当场抓到了）。另外 span 用 `contentEnd` 而不是行尾，
否则会把文件自己的换行符吞掉。

## 六、`checkpoint` 异步扫盘

`readdirSync` 递归扫盘同步阻塞主线程，而它在**每个 turn/start** 都跑一次。
改为 `fs/promises` 的 `readdir`，并加 `MAX_SNAPSHOT_FILES = 20000` 上限。
`snapshot()` / `fileCount()` / `undoLastTurn()` 相应改为 async。

## 七、TS/JS 符号索引（对标 Aider 的 repo map）

评审指出最大的能力差距：没有 AST 视图，模型只能盲猜关键词 grep。Aider 靠
Tree-sitter repo map 在 SWE-bench 领先。

**用 TypeScript Compiler API 是不必要的重**——只要**名字**，正则足够。新增
`src/core/symbols.ts`，提取导出符号：

```
- src/core/types.ts: asSeq, asSessionId, ..., Config, ApprovalDecision
- src/tools/bash.ts: splitShellSegments, rewriteWindowsSeparators, classifyCommand,
  decodeWindowsOutput, buildBashTool
```

本仓库实测 **2981 字符 / 32 行**，覆盖全部源文件。启动时算一次注入系统提示词
（`HARNESS_SYMBOL_MAP=0` 可关）。上限 3000 字符、400 文件，超出按**行边界**截断
并注明。

## 八、WSL2 执行通道

`classifyCommand` 的正则挡不住 `node -e "require('fs').rmSync(...)"`。WSL2 提供
真正的 Linux 边界。

先做了传输层（`HARNESS_SANDBOX=wsl2` 启用）：
- `toWslPath()`：`C:\a\b` → `/mnt/c/a/b`
- `wslCommand()`：`wsl.exe --cd <path> --exec bash -lc <cmd>`
- `detectWsl()`：`wsl -l -q` 输出是 **UTF-16LE**，且无发行版时退出码非 0，两者都要处理
- WSL 缺失时**回退宿主机**并告知，而不是拒绝执行

> **本机实测：WSL 尚未安装**（`wsl --status` 提示需 `wsl --install` 并重启）。
> 所以 2 条真实执行测试是 `skipIf` 跳过的，通过的是路径映射等纯逻辑部分。
> 这条通道要真正可用，需要你先装 WSL2。

## 九、测试自身的脆弱性（顺带修掉）

审批测试用固定延迟（1500ms）送键。我一度以为是自己的改动导致回归，**但回退到干净
HEAD 依然失败**——机器负载高时固定延迟不够。

已改为**输出驱动**：`runInteractivePaced` 支持 `waitFor[i]`，等到确认框真的出现
再送下一行（12s 上限，真挂起仍会失败）。

## 验证

- 全量 **275 passed | 2 skipped**（新增 4 个测试文件）
- `confine` 2 条、`bash-win` 引号 1 条、`surface` 3 条已确认在旧代码上**失败**
- `tsc` 与 `build` 干净

## 仍待讨论

- **WSL2 只是隔离，不是真沙箱**：容器内的 `/mnt/c` 依旧可写宿主。要做彻底隔离
  得走 Docker volume 挂载。
- 符号索引只认导出符号。未导出的内部实现仍然要靠 grep —— 要不要给热点文件
  也列内部函数？
- `looksUnfinished()` 仍是启发式。让模型输出结构化 `continue: true` 更可靠，
  但会改动协议。
