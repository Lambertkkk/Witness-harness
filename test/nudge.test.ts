/**
 * ADR 0027 — a text-only turn must not silently end a run that is mid-task,
 * but a genuine final answer must not be nudged either.
 *
 * `looksUnfinished()` is the gate. It is deliberately narrow: false negatives
 * only mean the old behaviour (the run stops), while false positives would burn
 * an extra model request on every completed turn.
 */
import { describe, it, expect } from "vitest";
import { looksUnfinished } from "../src/core/loop.js";

describe("looksUnfinished (ADR 0027)", () => {
  it("treats a next-step announcement as unfinished", () => {
    const cases = [
      "我已经读完了两个文件，接下来我准备创建两个服务组件。",
      "配置检查通过。下一步我会修改 package.json。",
      "读完了。现在我开始实现核心逻辑。",
      "分析完成，让我先看一下依赖关系。",
      "I've read the files. Next, I'll create the two components.",
      "Let me now write the implementation.",
    ];
    for (const c of cases) expect(looksUnfinished(c), c).toBe(true);
  });

  it("treats a completed answer as finished", () => {
    const cases = [
      "已完成。三个文件都改好了，测试全部通过。",
      "Done. All 210 tests pass.",
      "改完了，还有别的需要处理吗？",
      "结果是 42。",
      "",
      "   ",
    ];
    for (const c of cases) expect(looksUnfinished(c), c).toBe(false);
  });

  it("does not nudge when the plan is mentioned mid-report but the tail is a wrap-up", () => {
    // An early "接下来" inside a long report must not trigger a nudge if the
    // text ends with a conclusion.
    const long =
      "接下来我会说明细节。" + "x".repeat(300) + " 全部完成，测试通过。";
    expect(looksUnfinished(long)).toBe(false);
  });

  it("ignores a bare 'next' with no first-person intent", () => {
    expect(looksUnfinished("The next section describes the API.")).toBe(false);
  });
});

describe("first-turn coverage (ADR 0029)", () => {
  it("REGRESSION: a planning-only FIRST turn is also detected as unfinished", () => {
    // ADR 0027 gated nudging on `usedToolsThisRun`, so on turn ONE — before any
    // tool had run — a complex request answered with a plan and no tool call was
    // cut off immediately. The gate is now looksUnfinished() alone.
    const plan =
      "好的，这个需求需要分三步。接下来我将创建 3 个模块，" +
      "首先我来读取一下现有的配置。";
    expect(looksUnfinished(plan)).toBe(true);
  });

  it("still ignores a plain greeting on the first turn", () => {
    for (const g of ["你好", "在吗", "hello", "有什么可以帮你的？"]) {
      expect(looksUnfinished(g), g).toBe(false);
    }
  });
});
