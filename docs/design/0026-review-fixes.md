# ADR 0026：评审缺陷的核实与修复

> 状态：**部分实现**（2026-11-20）
> 来源：一份第三方代码评审。本文记录**逐条核实结果**——哪些是真 bug 并已修，
> 哪些是误判，哪些属于行为决策需要单独讨论。

## 核实方法

不看评审的结论，只看代码。每条都定位到具体行号复核，能写测试的写测试。

| 评审主张 | 核实结果 | 处置 |
|---|---|---|
| 工具执行时序倒挂（先并行后串行） | **属实，严重** | 已修 |
| `edit_file` 的 `$1`/`$&` 破坏 | **属实** | 已修 |
| 无同步输出（撕裂闪烁） | **属实** | 已修 |
| 无 resize 监听 | **属实** | 已修 |
| 输入行尾随空格 | **属实**（我加的测试抓到的） | 已修 |
| MCP 子进程 Windows 泄漏 | **属实** | 已修 |
| 锁队列中断残留 | **部分属实**（是残留而非死锁） | 已修 |
| `surface/replace` 时间线倒置 | **误判** | 不改 |
| 单轮纯文本即终止 | 属实，但属**行为决策** | 待讨论 |
| 60s 看门狗禁重试 | 属实，但属**行为决策** | 待讨论 |
| prompt 里重复注入工具清单 | 属实，但属**行为决策** | 待讨论 |
| 宽字符表不全 | 属实，低危 | 待讨论 |

---

## 一、工具执行时序倒挂（已修）

`runToolBatch` 把调用拆成「所有 parallel」和「所有 serial」两批，**先跑完所有
parallel，再跑 serial**。于是模型发

```
[ write_file("cfg.json")   // parallel:false  → serial
  read_file("cfg.json")    // parallel:true   → parallel ]
```

时，**读先于写执行**，读到旧内容或文件不存在。这不是理论问题——顺序在这里
就是因果。

修法：保留模型给的**源顺序**，只把**连续的** parallel 调用合批并发。
单次 parallel 调用仍然并发，顺序不再被打乱。

回归：`test/toolorder.test.ts`。**已验证该测试在旧代码上失败、新代码上通过。**

## 二、`edit_file` 破坏 `$1`（已修）

```ts
text.replace(a.old_string, a.new_string)   // 字符串第二参 → $& $1 $' 被解释
```

改代码时如果 `new_string` 里含 `$1`（正则替换、shell 变量），会被静默替换成
捕获组内容。改用函数式替换 `text.replace(old, () => new)`，返回值原样插入。

## 三、撕裂闪烁（已修）

两处：

1. **同步输出**：每帧用 `\x1b[?2026h` … `\x1b[?2026l`（DECSET 2026）包裹。
   支持的终端会整帧原子呈现，擦除与重绘之间不会被物理渲染捕捉到；
   不支持的终端直接忽略这两个序列，无副作用。
2. **节流**：`Renderer.paint()` 在 TTY 下合并到 ~33ms 一帧。此前每个流式
   delta 都触发一次全量擦除重绘，50~100 FPS。`flushTurn` / `beginConfirm` /
   `moveConfirm` / `endConfirm` / `toggleReasoning` 走 `paintNow()` 立即绘制，
   不受节流影响。

## 四、resize 失步（已修）

此前完全没有 `resize` 监听。拖动窗口后终端重新折行，而 `pstate.aboveRows`
仍是按旧宽度算的，下一帧的 `\x1b[NA` 光标上移量就错了——旧帧残留或冲刷
scrollback。

修法：监听 `output.on("resize")`，宽度变化时重置几何记账、清屏并从当前位置
整帧重画。

## 五、行尾空格（已修，测试抓到）

`composerPrompt()` 返回 `"  › "`（末尾有空格）。输入为空时画家原样输出，
屏幕上留下悬空空格——**破坏 Windows Terminal 的拖选复制**。
在 `drawRegion` 里对输入行 `trimEnd()`。

这条是 `tui-tty.test.ts` 的「无行尾空格」断言先失败的，不是我肉眼看出来的。

## 六、MCP 子进程泄漏（已修）

`mcp.ts` 的 `disconnect()` 用 `proc.kill()`。Windows 下 `spawn` 出的是
`cmd.exe` 外壳，`kill()` 只杀外壳，真正的 `node.exe` 服务继续跑并占着端口。
`bash.ts` 早就用了 `taskkill /pid X /T /F`，MCP 漏了。已补上同样的树状终止。

## 七、锁队列残留（已修）

`withFileLock` 排队阶段不监听 `signal`。调用方被超时/中断后，`req` 永远留在
`queue` 里；之后 `grant()` 会唤醒这个没人等的请求并让它持锁，**卡住该路径
后续所有写操作**。

修法：`acquire` 接受 `AbortSignal`，中断时把请求标记 `cancelled` 并移出队列；
`grant()` 发放前先清理已取消的请求；被取消的等待者不执行 `fn`、不持锁。

## 八、误判：`surface/replace` 时间线倒置（不改）

评审称摘要被 append 到日志末尾（seq 50），于是投影时摘要出现在 31~49 步之后，
时序颠倒。

**实际不会**：`deriveMessages()` 是 `for (const e of this.events)` **按 seq
顺序**遍历的，`surface/replace` 事件在它自己的 seq 位置被命中并 push 摘要，
不是遍历结束后追加。评审误读了代码。

## 验证

- 全量 **210/210**，`tsc --noEmit` 干净
- 新增 `test/toolorder.test.ts`（2 条，含已验证的回归）
- 新增 `test/paint.test.ts` 的「终端呈现卫生」3 条

## 仍待讨论

见文首表格后四行，都是**改变行为**而非修 bug，需要单独拍板。
