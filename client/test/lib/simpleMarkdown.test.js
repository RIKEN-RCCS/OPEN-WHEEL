/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { describe, expect, it } from "vitest";
import { inline, parseMarkdown } from "../../src/lib/simpleMarkdown.js";

const plain = (text)=>{
  return [{ type: "text", text }];
};

describe("simpleMarkdown", ()=>{
  it("finds code, bold, italic and links in a line", ()=>{
    expect(inline("run `a*b*c` **now** or *later*, see [the guide](https://example.com/a)")).toEqual([
      { type: "text", text: "run " }, { type: "code", text: "a*b*c" }, { type: "text", text: " " }, { type: "strong", text: "now" },
      { type: "text", text: " or " }, { type: "em", text: "later" }, { type: "text", text: ", see " },
      { type: "link", text: "the guide", href: "https://example.com/a" }
    ]);
  });
  it("leaves names, products and other links as they are", ()=>{
    for (const text of ["prepare_day_1 と check_day_2", "2 * 3 * 4", "[x](javascript:alert(1))", "<b onclick=\"x()\">y</b>", "**", "a ** b"])
      expect(inline(text)).toEqual(plain(text));
  });
  it("reads headings, lists and paragraphs with their line breaks", ()=>{
    expect(parseMarkdown("## 結果\n1. 一\n  - 二\n\n三\n四\n\n五")).toEqual([
      { type: "heading", parts: plain("結果") },
      { type: "item", number: "1", depth: 0, parts: plain("一") },
      { type: "item", number: null, depth: 1, parts: plain("二") },
      { type: "paragraph", lines: [plain("三"), plain("四")] },
      { type: "paragraph", lines: [plain("五")] }
    ]);
  });
  it("reads a table, also at the end of the text", ()=>{
    expect(parseMarkdown("| 日 | 水位 |\n|---|---:|\n| 1 | 0.6 |\n| 2 | 2.9 |")).toEqual([
      { type: "table", head: [plain("日"), plain("水位")], rows: [[plain("1"), plain("0.6")], [plain("2"), plain("2.9")]] }
    ]);
  });
  it("keeps code as written, also when its end is missing", ()=>{
    expect(parseMarkdown("```bash\n# not a heading\n  a | b\n```\nx")).toEqual([
      { type: "code", text: "# not a heading\n  a | b" }, { type: "paragraph", lines: [plain("x")] }
    ]);
    expect(parseMarkdown("```\nabc")).toEqual([{ type: "code", text: "abc" }]);
  });
  it("is quick with long unclosed text", ()=>{
    const start = Date.now();
    parseMarkdown("*a ".repeat(3000) + "\n" + "[".repeat(5000) + "\n" + "|-".repeat(3000));
    expect(Date.now() - start).toBeLessThan(500);
  });
});
