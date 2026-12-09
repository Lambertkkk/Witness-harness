# v4 步骤② 交付：12 个 primitives + `/__ui` 视觉基准页

> 按 v4 §5 顺序：**tokens + 检查脚本 → primitives + /__ui → composites → 逐栏替换 → 验收**。
> 步骤① 已交付（见 `V4-STEP1-DELIVERY.md`），本文件是步骤②。

---

## 0. 一句话结论

设计系统现在有**可执行的约束**和**可看的基准页**：
审美不再靠每次改组件时口头提醒，而是靠 `check:ui` 拦截 + `/__ui` 逐态对照。

---

## 1. 交付的 12 个 primitives（`src/ui/primitives/`）

| # | 基元 | 职责 |
|---|---|---|
| 1 | `Surface` | 栅格宪法本体：`head 44 / body 滚动 / foot 32`，栏容器独占背景，段一律透明 |
| 2 | `Block` | **唯一**内容块皮肤：elevated 底 + 1px 描边 + 顶部内高光 + 10px 圆角 + 14/16 padding；`quiet` 只留描边 |
| 3 | `Text` | 6 档字阶 × 3 档文字色 × 3 档字重；**拒绝外部传 fontSize**；`numeric` 走等宽数字 |
| 4 | `Icon` | lucide 单一包装，默认 16px / stroke 1.5，只有 sm/md/lg 三档 |
| 5 | `Button` | 6 个意图（primary/secondary/subtle/outline/ghost/danger）× 5 个尺寸 |
| 6 | `IconButton` | 28×28，**`label` 必填**（图标按钮必须有无障碍名） |
| 7 | `Chip` | 标签与计数两种形态，永不实心强调色 |
| 8 | `Divider` | 1px 线——线制造秩序，色带切割屏幕 |
| 9 | `ScrollArea` | 原生滚动 + 边缘淡出，**只在内容溢出时出现**，且淡出作用于内层不遮滚动条 |
| 10 | `StatusDot` | 5 状态 6px 降饱和，只有 `running` 缓慢呼吸 |
| 11 | `Segmented` | 选中段用阴影抬起而非第二强调色；方向键/Home/End 完整键盘导航 |
| 12 | `Progress` | 条形与环形，数据驱动时才动，本身不带文字 |

**单一实现，两个拼写**：`Column` / `Block` / `StatusDot` / `Button` 的旧路径现在是纯别名
（`components/layout/Column.tsx` 等只做 re-export），业务层 import 不用改，也不会出现两份漂移的实现。

---

## 2. `/__ui` 视觉基准页

- **独立路由**，不在主导航，不进设置页——按 v4 提醒，它是开发期基准页。
- 用产品**同样的三栏栅格宪法**跑，因为只在白页上验过的设计系统等于没验。
- 左栏：分区导航 + 主题切换（Dark/Light）
- 中栏：Surface / Type / Controls / Feedback / Layout 五段，每段展示**完整状态矩阵**
- 右栏：live token 参考——阶梯（hex + 明度 + 相邻差）、文字色、语义色、密度对照
- 右栏密度行可点击，直接切换 `comfortable / compact` 实时预览

```
http://127.0.0.1:5173/__ui
```

---

## 3. 顺带修掉的三个真问题

### 3.1 Light 主题的阶梯是断的

原 light 调色板里 `elevated` 和 `composer` **都是纯白**，明度差 0——眯眼根本分不出层级。
重做 light 阶梯：

| 表面 | dark | L | light | L |
|---|---|---|---|---|
| base | `#0c0d10` | 13.0 | `#d7dae2` | 218.0 |
| sidebar | `#14161a` | 21.9 | `#dfe2eb` | 226.1 |
| canvas | `#1b1d22` | 29.0 | `#eef1f7` | 240.8 |
| dock | `#23262c` | 37.8 | `#e7eaf2` | 234.0 |
| elevated | `#2b2f36` | 46.6 | `#f7f9fc` | 248.7 |
| composer | `#343941` | 56.4 | `#ffffff` | 255.0 |

按明度排序后，**两种主题的相邻差分别是**：
- dark：+8.9 / +7.1 / +8.8 / +8.8 / +9.8
- light：+8.1 / +7.9 / +6.8 / +8.0 / +6.3

全部 ≥6。dark 的 chassis 也从 `#101114` 调暗到 `#0c0d10`（`electron/main.cjs` 的
`backgroundColor` 同步改），base→sidebar 才够 6。

### 3.2 明度算法两套

`tokens.test.ts` 用 Rec.601，页面用 Rec.709，数字对不上。
统一成 **Rec.601**——页面上显示的数字就是 CI 断言的数字。

### 3.3 焦点环不统一

原来 `:focus-visible` 是散写的 `2px solid var(--color-accent)`。
现在进 token：`--focus-width` / `--focus-offset` / `--focus-color`，
并提供 `.focus-ring` 工具类，**所有可交互基元共用同一个焦点环**——
hover 永不显示，只有键盘焦点显示，且不引入第二个强调色。

---

## 4. 新增的验收测试

`src/styles/tokens.test.ts` 增加一条 `it.each(["dark","light"])`：

```
按明度排序后，六个表面相邻差 >= 6，且六个值互不相同
```

这是 v4 验收 #9 的可执行版本。dark/light **两个主题都锁**，防止以后只调一个主题。

现有测试 9 个（tokens）+ 6（reducer）+ 8（markdown）= **23 passed**。

---

## 5. 验证结果

| 检查 | 结果 |
|---|---|
| `pnpm tokens` | ✅ 生成 tokens.css |
| `pnpm exec tsc --noEmit` | ✅ 0 错误 |
| `pnpm run check:ui` | ✅ **74 文件 / 0 违规**（比步骤① 多 14 个文件） |
| `pnpm exec vitest run` | ✅ **23 tests passed** |
| `pnpm run build` | ✅ 构建成功 |
| `/__ui` dark | ✅ 三栏分明、阶梯单调、状态矩阵齐全 |
| `/__ui` light | ✅ 同上，实时切换无闪白 |
| 主应用 `/` | ✅ 渲染完整，三栏 head/foot 对齐成一条网格线 |

---

## 6. 下一步（步骤③）

- **11 个 composites**（`src/ui/composites/`）：由 primitives 组合，含业务语义——
  会话行、工具调用行、代码块、审批卡、diff 行、面板页签、命令项、设置项等
- 然后步骤④ **逐栏替换**：左栏 → 中栏 → 右栏 → 首页，每步截图
- 最后步骤⑤ 栅格取色验收（x=100/800/1400 三色不同；每栏 y=100/400/800 三色相同）+ 眯眼测试
