# ADR 0038: 流式与完成态分离的 Markdown 渲染 (Streaming vs Complete Markdown Rendering)

- **日期**：2026-11-24
- **状态**：已采纳 / 已实施

## 背景

在终端 TUI（瑞士极简风格设计）中，Assistant 的回答输出体验存在格式错乱问题：
1. **未接入格式化渲染**：`src/cli.ts` 的 `liveLines()` 原本直接对 `v.answer.split("\n")` 遍历并输出原始字符串，导致模型吐出的 `### 标题`、`**加粗**`、`` `代码` ``、````ts 代码块 ````、`| 单元格 |` 未经格式化，原样裸露在终端上。
2. **表格竖线错位（阶梯状乱排）**：Markdown 表格行未经两阶段扫描，单元格直接按行输出，各行垂直分隔线 `│` 未按列内最大视觉列宽对齐，遇中文字符时错位更加严重。
3. **代码块写死 68 列与暴力截断**：`MAX_FRAME = 68` 写死，在宽屏终端下右侧留白严重且过早被省略号 `…` 裁剪。
4. **标题嵌入 `\n` 干扰光标几何**：标题行内部拼接 `\n`，破坏了 `paint.ts` 的行高与光标回退计算。

---

## 决策与设计方案（方案 1：流式态与完成态分离）

### 1. 流式态（Streaming）与完成态（Complete）分离
- **流式阶段 (`streaming: true` / `v.running === true`)**：
  - 核心要求：**轻量、稳定、零跳动（No Jitter）**。
  - 表格按行直出，跳过分割线，不对历史行做昂贵的全表重排，避免每到达一个 Token 全表列宽动态伸缩引起的视觉晃动。
  - 代码块保持开放导轨 `│ `，未闭合反引号也能平滑渲染代码内容。
- **完成态 (`streaming: false` / `v.running === false`)**：
  - 在 `turn_end` 时，`v.endTurn()` 将 `v.running` 设为 `false`，随后 `flushTurn()` 触发完成态重绘。
  - **表格列宽自适应对齐**：使用 `displayWidth`（准确计算 CJK 中文宽字符为 2 列）扫描该表所有行的每个单元格，计算各列最大宽度，用 `padToWidth` 填充空格，并生成标准极简分割线 `─┼─`，确保所有竖线 `│` 在垂直方向严格对齐。
  - **代码块视口自适应**：依据终端 `cols` 动态分配代码框宽度（`cols - 6`），充分利用宽屏终端空间。
  - **标题单行化**：标题去除首部 `\n`，仅在上一个元素非空时自然垫入空行，保护 `drawRegion` 的行高测算。

### 2. TUI 生命周期接入
在 `src/cli.ts` 的 `liveLines()` 中统一桥接：
```ts
if (v.answer) {
  const rendered = renderMarkdown(v.answer, {
    cols: TERM_COLS(),
    streaming: v.running,
  });
  for (const l of rendered.split("\n")) {
    out.push(l ? MARGIN + l : "");
  }
  out.push("");
}
```
保证了流式过程中渲染极速丝滑，而在回合落地提交到 scrollback 时，呈现出出版级对齐的精致排版。
