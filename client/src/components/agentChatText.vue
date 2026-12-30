/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
<!--
  One message in the talk with the AI agent. The agent's words are shown with the simple
  Markdown of lib/simpleMarkdown.js, the person's own words as they were typed.
  A long message is folded; a click shows all of it.
-->
<template>
  <div>
    <div :class="['agent-chat-text', { 'agent-chat-folded': long && !unfolded }]">
      <div
        v-if="!markdown"
        class="text-pre-wrap"
      >
        {{ text }}
      </div>
      <template
        v-for="(block, i) in blocks"
        v-else
        :key="i"
      >
        <pre v-if="block.type === 'code'"><code>{{ block.text }}</code></pre>
        <p
          v-else-if="block.type === 'heading'"
          class="font-weight-bold"
        >
          <inline-parts :parts="block.parts" />
        </p>
        <div
          v-else-if="block.type === 'item'"
          class="agent-chat-item"
          :style="{ marginLeft: `${block.depth * 16}px` }"
        >
          <span>{{ block.number ? `${block.number}.` : "・" }}</span>
          <span><inline-parts :parts="block.parts" /></span>
        </div>
        <div
          v-else-if="block.type === 'table'"
          class="agent-chat-table"
        >
          <table>
            <thead>
              <tr>
                <th
                  v-for="(cell, c) in block.head"
                  :key="c"
                >
                  <inline-parts :parts="cell" />
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, r) in block.rows"
                :key="r"
              >
                <td
                  v-for="(cell, c) in row"
                  :key="c"
                >
                  <inline-parts :parts="cell" />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else>
          <template
            v-for="(line, l) in block.lines"
            :key="l"
          >
            <br v-if="l > 0">
            <inline-parts :parts="line" />
          </template>
        </p>
      </template>
    </div>
    <v-btn
      v-if="long"
      size="x-small"
      variant="text"
      color="primary"
      :text="unfolded ? 'たたむ' : '続きを表示'"
      data-cy="agent-message-fold-btn"
      @click="unfolded = !unfolded"
    />
  </div>
</template>

<script>
"use strict";
import { h } from "vue";
import { parseMarkdown } from "../lib/simpleMarkdown.js";

const LONG_LINES = 14;
const LONG_TEXT = 500;

const inlineParts = ({ parts })=>{
  return parts.map((e)=>{
    if (e.type === "text")
      return e.text;
    if (e.type === "link")
      return h("a", { href: e.href, target: "_blank", rel: "noopener noreferrer" }, e.text);
    return h(e.type, e.text);
  });
};
inlineParts.props = ["parts"];

export default {
  name: "AgentChatText",
  components: { inlineParts },
  props: {
    text: { type: String, required: true },
    markdown: { type: Boolean, default: false }
  },
  data() {
    return { unfolded: false };
  },
  computed: {
    blocks() {
      return parseMarkdown(this.text);
    },
    long() {
      return this.text.length > LONG_TEXT || this.text.split("\n").length > LONG_LINES;
    }
  }
};
</script>

<style>
.agent-chat-text p,
.agent-chat-text pre,
.agent-chat-table {
  margin-bottom: 6px;
}
.agent-chat-text > :last-child {
  margin-bottom: 0;
}
.agent-chat-text pre,
.agent-chat-table {
  overflow-x: auto;
}
.agent-chat-text pre {
  padding: 6px 8px;
  border-radius: 4px;
}
.agent-chat-text pre,
.agent-chat-text p code,
.agent-chat-item code,
.agent-chat-table code {
  background: rgba(var(--v-theme-on-surface), 0.08);
  font-size: 12px;
}
.agent-chat-item {
  display: flex;
  gap: 4px;
}
.agent-chat-table table {
  border-collapse: collapse;
}
.agent-chat-table th,
.agent-chat-table td {
  padding: 2px 8px;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.25);
  text-align: left;
}
.agent-chat-folded {
  max-height: 200px;
  overflow: hidden;
  mask-image: linear-gradient(#000 75%, transparent);
}
</style>
