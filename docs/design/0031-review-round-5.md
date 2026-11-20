# ADR 0031：评审第五轮——两条我自己引入的破坏性 bug

> 状态：**已确认并实现**（2026-11-20）
> 第五份评审，8 条。逐条实测后 **7 条属实**，其中 2 条是**我上一轮亲手引入**的
> 破坏性问题。第 4 条在本机无法复现（Windows 无权限创建符号链接），但代码
> 逻辑成立，一并修了。

## 一、`locateForEdit` 降级匹配吞掉同行代码（数据破坏，我引入的）

ADR 0029 的三级降级有一个致命边界错误：我把匹配区间**无条件扩展到整行边界**。

```ts
const spanStart = normalized.spans[firstLine]!.start;   // 行首，第 0 列
const spanEnd = normalized.spans[lastLine]!.contentEnd; // 行尾
```

**实测**（模型多发了一个行尾空格，精确匹配失败，降级到 Level 1）：

```
原文件：  const a = 1; const b = 2;
替换后：  const b = 3;          ← const a = 1; 被静默删除
```

`index=0 len=25`，整行被吃掉。

**修法**：只有**整行（或跨行）**的匹配才允许扩展到行边界；**行内子串**必须保留
真实列偏移。并且要验证归一化没有改动匹配点**之前**的文本——如果不一致，说明
真实列未知，**直接拒绝**而不是猜。

宁可报错让模型重读，也不能悄悄改坏文件。

## 二、`cancel` 之后批次里剩余工具照常执行（安全破坏，我引入的）

ADR 0030 让 `cancel` 调用 `requestAbort()`，把 `signal.aborted` 置真。但
`executeBatch` 的循环**没有任何 abort 检查**：

```ts
for (let i = 0; i < calls.length;) {   // 无 signal.aborted 判断
  out.push(await runOne(head));
  i++;
}
```

于是模型在同一轮返回 `[bash("清理"), write_file("config.json")]` 时：用户按 cancel
→ 第一个被拒 → **`write_file` 仍然执行**。用户已经明确喊停，文件还在被改。

**修法**：循环开头、并发分片之间都检查 `signal.aborted`；未执行的调用补一条
`[运行已取消] 该工具调用未执行。` 结果，保证事件流完整（否则模型会看到缺失的
工具结果）。

## 三、`[c] cancel` 画在屏幕上但键盘选不中（我引入的）

加第 4 个选项时忘了改取模：

```ts
c.selected = ((((c.selected + delta) % 3) + 3) % 3) as 0 | 1 | 2;
```

高亮只能在 `[y] → [n] → [a]` 之间循环，**永远到不了 `[c]`**。类型断言还把这个
错误压住了，编译器没报。

**修法**：`% 4`，类型改 `0 | 1 | 2 | 3`（state.ts 里也一起改，让类型真的能
拦住下次）。

## 四、悬空软链接仍可逃逸（本机无法复现，逻辑成立）

ADR 0029 的 `canonicalizeNearest` 用 `existsSync` 判断节点是否存在。但
`existsSync` **跟随软链接**：一个指向"尚不存在的目标"的悬空链接返回 `false`，
于是被当成普通缺失路径跳过，继续向上找父目录——父目录在工作区内，检查通过。
而 `writeFileSync` 会顺着链接把文件创建到**工作区外**。

**修法**：改用 `lstatSync`（不跟随）判断是否为链接；是链接就 `realpathSync`，
失败（悬空）则 `readlinkSync` 读原始链接文本，拼成绝对目标再校验。

> 本机 Windows 无权限创建符号链接（`EPERM`），这条**无法实测复现**。测试写成
> "能创建就断言拒绝，不能创建就跳过"，不假装验证过。

## 五、`approvalScope` 跳过 flag 写反（我引入的）

```ts
// 注释说跳过 flag，代码却在遇到 flag 时直接放弃
if (sub && !sub.startsWith("-")) return `${head} ${sub}`;
return head;     // ← git -C repo push 变成裸 "git"
```

`git -C repo push` 的 scope 退化成 `git`。用户选一次 `[a] always`，本会话内
`git reset --hard`、`git push -f` **全部静默免审**——比不修更危险。

**修法**：真正遍历跳过 flag，并识别**带值 flag**（`-C`、`--git-dir` 等），
避免把 flag 的值当成子命令（`git -C repo push` 不能解析成 `git repo`）。

## 六、符号索引三处漏提取

ADR 0029 的注释声称 `export default` 已被覆盖，**实际没有**——正则要求
`function` 紧跟 `export`，`default` 打断匹配，所有默认导出（前端组件几乎都是）
全部丢失。

另外：
- `export { type User }` 提取出字面量 `type`，被标识符校验丢弃 → 类型符号消失
- `export { local as publicApi }` 取的是 `local`，但外部按 `publicApi` 引用 → 给出无法 import 的名字

三条都已修。

## 七、`c` 漏出防抖、WSL 无法中断

- 单键审批后 2 秒内的防抖正则是 `/^[yna]$/i`，加了 `c` 却没更新 → 按 `c` 取消
  后的抖动字符会漏进 steering。
- `runInWsl` 不接收 `signal`，超时只 `child.kill()`——在 Windows 上只杀掉
  `wsl.exe` 客户端，**Linux 内进程变孤儿继续跑**。改为透传 signal，并用
  `wsl.exe --exec pkill -9 -f` 杀进程组。

## 验证

- 全量 **307 passed / 2 skipped**（新增 `regressions-31.test.ts` 8 条）
- 已确认这些测试在旧代码上**失败 6 条**
- `tsc` 与 `build` 干净

两条旧测试的期望本身是错的（`git -C repo push` 曾期望裸 `git`；`as` 别名曾期望
左侧名），已按正确行为更新并注明原因。

## 仍待讨论

- 行内降级匹配现在遇到"首部空格被归一化"会**直接拒绝**。成功率与安全性的权衡
  是否合适？可以考虑回退到"要求模型提供更多上下文"。
- `executeBatch` 中止后，已完成的工具结果照常回给模型。要不要在 prompt 里明确
  告知"本轮被用户中止"？
- WSL 的 `pkill -f <命令前 120 字符>` 靠子串匹配，可能误杀无关进程。有没有更
  精确的进程组归属方式？
