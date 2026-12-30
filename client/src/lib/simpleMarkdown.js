/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * The part of Markdown that AI agents use in short answers: headings, lists, tables, code,
 * bold, italic and links. The result is plain data (simpleMarkdown.vue draws it), never HTML,
 * so a text cannot bring its own elements or scripts onto the screen.
 */
const INLINE = /`([^`\n]+)`|\*\*([^\n]+?)\*\*|\*([^\s*](?:[^*\n]*[^\s*])?)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/;
const FENCE = /^\s*```/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const ITEM = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const RULER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/**
 * @param {string} text - one line
 * @returns {{type: string, text: string, href?: string}[]} - type: text, code, strong, em or link
 */
export function inline(text) {
  const found = [];
  let rest = text;
  for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
    if (m.index > 0)
      found.push({ type: "text", text: rest.slice(0, m.index) });
    const [whole, code, strong, em, label, href] = m;
    if (code)
      found.push({ type: "code", text: code });
    else if (strong)
      found.push({ type: "strong", text: strong });
    else if (em)
      found.push({ type: "em", text: em });
    else
      found.push({ type: "link", text: label, href });
    rest = rest.slice(m.index + whole.length);
  }
  if (rest)
    found.push({ type: "text", text: rest });
  return found;
}

function cells(line) {
  return line.trim().replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((e)=>{
      return inline(e.trim());
    });
}

/**
 * @param {string} text - the message
 * @returns {object[]} - blocks: {type: "code", text}, {type: "heading", parts}, {type: "table", head, rows},
 *   {type: "item", number, depth, parts} or {type: "paragraph", lines}
 */
export function parseMarkdown(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const blocks = [];
  let open = null; //the paragraph that the next line continues
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      const code = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++)
        code.push(lines[i]);
      blocks.push({ type: "code", text: code.join("\n") });
      open = null;
      continue;
    }
    if (line.includes("|") && lines[i + 1]?.includes("|") && RULER.test(lines[i + 1])) {
      const table = { type: "table", head: cells(line), rows: [] };
      for (i += 2; i < lines.length && lines[i].includes("|"); i++)
        table.rows.push(cells(lines[i]));
      i--;
      blocks.push(table);
      open = null;
      continue;
    }
    const heading = HEADING.exec(line);
    const item = ITEM.exec(line);
    if (heading) {
      blocks.push({ type: "heading", parts: inline(heading[2]) });
      open = null;
    } else if (item) {
      blocks.push({ type: "item", number: item[2] ?? null, depth: Math.min(3, Math.floor(item[1].length / 2)), parts: inline(item[3]) });
      open = null;
    } else if (!line.trim()) {
      open = null;
    } else if (open) {
      open.lines.push(inline(line));
    } else {
      open = { type: "paragraph", lines: [inline(line)] };
      blocks.push(open);
    }
  }
  return blocks;
}
