import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "./markdown";

/** Visible text a reader sees: inline span values concatenated,
 *  block markers (bold, heading hashes, pipes) stripped. */
function visibleInline(text: string): string {
  return parseInline(text)
    .map((s) => s.value)
    .join("");
}

function visibleBlocks(src: string): string {
  return parseMarkdown(src)
    .map((b) => {
      switch (b.kind) {
        case "code":
          return b.code;
        case "heading":
          return visibleInline(b.text);
        case "quote":
          return visibleInline(b.text);
        case "list":
          return b.items.map(visibleInline).join("\n");
        case "table":
          return [b.headers, ...b.rows].map((r) => r.map(visibleInline).join("|")).join("\n");
        case "text":
          return b.text
            .split(/\n{2,}/)
            .map(visibleInline)
            .join("\n\n");
      }
    })
    .join("\n");
}

describe("parseInline faithful reconstruction", () => {
  it("preserves every character of CJK prose with bold spans", () => {
    const src =
      "但当颗粒小到**几纳米**，事情变了：激子的「活动范围」被物理限制住了，这叫**量子限域（quantum confinement）**。\n\n**比喻**：把一根吉他弦两端按紧，按得越短（弦越短），音调越高（频率越高）。电子被关在更小的盒子里，能级间隔就变大。";
    const expected =
      "但当颗粒小到几纳米，事情变了：激子的「活动范围」被物理限制住了，这叫量子限域（quantum confinement）。\n\n比喻：把一根吉他弦两端按紧，按得越短（弦越短），音调越高（频率越高）。电子被关在更小的盒子里，能级间隔就变大。";
    expect(visibleInline(src)).toBe(expected);
  });

  it("preserves mixed bold/code/link runs", () => {
    const src = "先 `cd` 到目录，再**构建**然后看 [文档](https://example.com/a?b=1) 里的**说明**。";
    expect(visibleInline(src)).toBe("先 cd 到目录，再构建然后看 文档 里的说明。");
  });

  it("handles a long bracket-heavy paragraph without quadratic blow-up", () => {
    // Regression: the link check regexed slice(i) at every `[`,
    // copying the rest of the paragraph each time.
    const src = "数组[0]与[1]以及[note]不是链接，[文档](https://example.com/x)是。".repeat(2000);
    const spans = parseInline(src);
    const links = spans.filter((s) => s.kind === "link");
    expect(links).toHaveLength(2000);
    expect(links[0]?.value).toBe("文档");
  });
});

describe("parseMarkdown faithful reconstruction", () => {
  it("keeps every table row and cell", () => {
    const src = [
      "## 3.2 结果：带隙可以被「尺寸」调",
      "",
      "| 颗粒直径 | 有效带隙 | 发光颜色 |",
      "|---|---|---|",
      "| 约 2 nm | 大 | 蓝 |",
      "| 约 4 nm | 中 | 绿/黄 |",
      "| 约 6 nm | 小 | 红 |",
      "",
      "同尺寸材料，颜色可调。",
    ].join("\n");
    const vis = visibleBlocks(src);
    expect(vis).toContain("颗粒直径|有效带隙|发光颜色");
    expect(vis).toContain("约 2 nm|大|蓝");
    expect(vis).toContain("约 4 nm|中|绿/黄");
    expect(vis).toContain("约 6 nm|小|红");
    expect(vis).toContain("结果：带隙可以被「尺寸」调");
    expect(vis).toContain("同尺寸材料，颜色可调。");
  });

  it("keeps fenced code content verbatim", () => {
    const src = "```text\n再加一条：**熔点低（Tg 几十度）回来。\n第二行 | 优点 | 缺点\n```";
    const vis = visibleBlocks(src);
    expect(vis).toContain("再加一条：**熔点低（Tg 几十度）回来。");
    expect(vis).toContain("第二行 | 优点 | 缺点");
  });
});
