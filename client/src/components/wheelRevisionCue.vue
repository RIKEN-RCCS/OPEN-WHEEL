/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
<!--
  A small cue in the workflow editor's tool bar that shows who is changing the
  project. While an AI agent's MCP edits are arriving it reads "AI が編集中"; otherwise it shows
  the last change and its author. Workflow.vue forwards the server's "wheelActivity" (one per
  operation of a stepwise batch) and "wheelRevision" (one per finished edit) events to it.
-->
<template>
  <v-chip
    v-if="text"
    size="small"
    label
    :variant="active ? 'flat' : 'outlined'"
    :color="active ? 'amber' : undefined"
    class="mx-2"
    data-cy="workflow-revision-cue"
  >
    {{ text }}
  </v-chip>
  <agent-message-panel ref="messages" />
  <edit-hold-dialog />
</template>

<script>
"use strict";
import agentMessagePanel from "./agentMessagePanel.vue";
import editHoldDialog from "./editHoldDialog.vue";

const ACTIVE_MS = 3000;
const isAgent = (actor)=>{
  return typeof actor === "string" && actor.startsWith("mcp:");
};
const clock = (at)=>{
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n)=>{
    return String(n).padStart(2, "0");
  }).join(":");
};

export default {
  name: "WheelRevisionCue",
  components: { agentMessagePanel, editHoldDialog },
  data: ()=>{
    return { last: null, activeUntil: 0, now: 0, timer: null };
  },
  computed: {
    active() {
      return this.now < this.activeUntil;
    },
    text() {
      if (this.active) {
        return "AI が編集中";
      }
      if (!this.last) {
        return "";
      }
      const who = isAgent(this.last.actor) ? "AI" : "あなた";
      return `最終変更: ${who}（${this.last.op}）${clock(this.last.at)}`;
    }
  },
  beforeUnmount() {
    clearTimeout(this.timer);
  },
  methods: {
    startMessages(onSIO) {
      this.$refs.messages.start(onSIO);
    },
    onActivity(entry) {
      if (isAgent(entry?.actor)) {
        this.markActive(true);
      }
    },
    onRevision(entry) {
      if (!entry?.op) {
        return;
      }
      this.last = { actor: entry.actor, op: entry.op, at: entry.at || Date.now() };
      this.markActive(isAgent(entry.actor));
      this.$refs.messages.onRevision(entry);
    },
    markActive(agent) {
      this.now = Date.now();
      this.activeUntil = agent ? this.now + ACTIVE_MS : 0;
      clearTimeout(this.timer);
      if (agent) {
        this.timer = setTimeout(()=>{
          this.now = Date.now();
        }, ACTIVE_MS + 50);
      }
    }
  }
};
</script>

<!-- One row holds the project name, the status, this cue and the menu. A long name must not push the
     others over each other or out of the window: only the name gives way. -->
<style>
[data-cy="workflow-project_name-text"] {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-cy="workflow-project_name-text"] ~ * {
  flex-shrink: 0;
}
</style>
