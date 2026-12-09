/**
 * Markdown block parser contract.
 *
 * The regression that motivated these: a reply containing `## 项目概览`
 * rendered the literal "##" because headings were not a block kind.
 */
import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "../lib/markdown";

describe("parseMarkdown", () => {
  it("parses headings instead of leaving the hashes in the text", () => {
    const blocks = parseMarkdown("## 项目概览\n\n正文内容。");
    expect(blocks[0]).toEqual({ kind: "heading", level: 2, text: "项目概览" });
    expect(blocks[1]).toEqual({ kind: "text", text: "正文内容。" });
  });

  it("parses GFM tables into header/rows/alignments", () => {
    const blocks = parseMarkdown(
      "前言\n\n| 问题 | 考点 |\n| :--- | ---: |\n| GIL | `thread` |\n| 装饰器 | **重点** |\n\n后记",
    );
    expect(blocks.map((b) => b.kind)).toEqual(["text", "table", "text"]);
    const table = blocks[1];
    expect(table.kind).toBe("table");
    if (table.kind === "table") {
      expect(table.headers).toEqual(["问题", "考点"]);
      expect(table.aligns).toEqual(["left", "right"]);
      expect(table.rows).toEqual([
        ["GIL", "`thread`"],
        ["装饰器", "**重点**"],
      ]);
    }
  });

  it("parses fenced code with a language", () => {
    const blocks = parseMarkdown("说明：\n\n```ts\nconst a = 1;\n```\n\n结束");
    expect(blocks.map((b) => b.kind)).toEqual(["text", "code", "text"]);
    const code = blocks[1];
    expect(code.kind === "code" && code.lang).toBe("ts");
    expect(code.kind === "code" && code.code).toBe("const a = 1;");
  });

  it("renders an unterminated fence while still streaming", () => {
    const blocks = parseMarkdown("前言\n\n```js\nconst x = 2");
    const code = blocks.at(-1);
    expect(code?.kind).toBe("code");
    expect(code?.kind === "code" && code.code).toBe("const x = 2");
  });

  it("groups consecutive bullets into one list", () => {
    const blocks = parseMarkdown("- 甲\n- 乙\n- 丙");
    expect(blocks).toHaveLength(1);
    const list = blocks[0];
    expect(list.kind === "list" && list.items).toEqual(["甲", "乙", "丙"]);
    expect(list.kind === "list" && list.ordered).toBe(false);
  });

  it("groups ordered lists separately from unordered ones", () => {
    const blocks = parseMarkdown("1. 一\n2. 二\n\n- 甲");
    expect(blocks.map((b) => b.kind)).toEqual(["list", "list"]);
    expect(blocks[0].kind === "list" && blocks[0].ordered).toBe(true);
    expect(blocks[1].kind === "list" && blocks[1].ordered).toBe(false);
  });

  it("parses block quotes", () => {
    const blocks = parseMarkdown("> 引用一\n> 引用二");
    expect(blocks[0]).toEqual({ kind: "quote", text: "引用一\n引用二" });
  });

  it("keeps a single newline inside one text block (soft wrap)", () => {
    const blocks = parseMarkdown("第一行\n第二行");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind === "text" && blocks[0].text).toBe("第一行\n第二行");
  });
});

describe("parseInline", () => {
  it("splits code and bold spans without leaking markers", () => {
    const spans = parseInline("用 `pnpm test` 跑，**必读**这段");
    expect(spans).toEqual([
      { kind: "text", value: "用 " },
      { kind: "code", value: "pnpm test" },
      { kind: "text", value: " 跑，" },
      { kind: "bold", value: "必读" },
      { kind: "text", value: "这段" },
    ]);
  });
});
