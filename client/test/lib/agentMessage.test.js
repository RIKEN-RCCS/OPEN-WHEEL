/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { describe, expect, it } from "vitest";
import { MAX_TEXT, sameElsewhere } from "../../src/lib/agentMessage.js";

describe("the request to do the same in similar places", ()=>{
  it("stands alone when the person has written nothing", ()=>{
    expect(sameElsewhere("  ")).toBe("つなぎ直した所と似た所も、同じように直してください。");
  });
  it("carries the person's words to their end", ()=>{
    const words = `${"あ".repeat(900)}ただし deep は変えない`;
    expect(sameElsewhere(words).endsWith("ただし deep は変えない")).toBe(true);
  });
  it("is refused instead of cut when it gets too long", ()=>{
    const room = MAX_TEXT - sameElsewhere("a").length + 1;
    expect(sameElsewhere("a".repeat(room))).toHaveLength(MAX_TEXT);
    expect(sameElsewhere("a".repeat(room + 1))).toBeNull();
  });
});
