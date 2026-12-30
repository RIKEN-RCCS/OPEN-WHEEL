/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Who changed the workflow.
 * Shows each "wheelChangeNotice" from the server as a short, non-blocking
 * message and keeps the latest ones in a small history menu.
 */
<template>
  <v-menu
    location="bottom end"
    :close-on-content-click="false"
    @update:model-value="(open)=>{ if (open) unread = 0; }"
  >
    <template #activator="{ props }">
      <v-btn
        v-bind="props"
        icon
        variant="text"
        title="変更の履歴"
        data-cy="workflow-change_history-btn"
      >
        <v-badge
          :model-value="unread > 0"
          :content="unread"
          color="info"
        >
          <v-icon icon="mdi-history" />
        </v-badge>
      </v-btn>
    </template>
    <v-card
      min-width="360"
      max-width="520"
      data-cy="workflow-change_history-list"
    >
      <v-card-subtitle class="pt-2">
        変更の履歴
      </v-card-subtitle>
      <v-list
        density="compact"
        max-height="360"
      >
        <v-list-item
          v-if="history.length === 0"
          subtitle="まだ変更はありません"
        />
        <v-list-item
          v-for="item in history"
          :key="item.key"
          :prepend-icon="iconOf(item)"
          :base-color="item.kind === 'rejected' ? 'warning' : undefined"
        >
          <v-list-item-title class="text-wrap text-body-2">
            {{ item.text }}
          </v-list-item-title>
          <v-list-item-subtitle>
            {{ timeOf(item) }}
          </v-list-item-subtitle>
        </v-list-item>
      </v-list>
    </v-card>
  </v-menu>
  <v-snackbar
    v-model="show"
    location="bottom end"
    :timeout="latest?.kind === 'rejected' ? 9000 : 6000"
    :color="latest?.kind === 'rejected' ? 'warning' : 'info'"
    variant="tonal"
    data-cy="workflow-change_notice-snackbar"
  >
    <v-icon
      :icon="iconOf(latest)"
      start
    />
    {{ latest?.text }}
    <template #actions>
      <v-btn
        variant="text"
        text="閉じる"
        @click="show=false"
      />
    </template>
  </v-snackbar>
</template>

<script>
const MAX_HISTORY = 20;
let counter = 0;

export default {
  name: "ChangeNotices",
  data() {
    return { show: false, latest: null, history: [], unread: 0 };
  },
  methods: {
    add(notice) {
      if (!notice || typeof notice.text !== "string") {
        return;
      }
      const item = { ...notice, key: ++counter };
      this.history = [item, ...this.history].slice(0, MAX_HISTORY);
      this.unread = Math.min(this.unread + 1, 99);
      this.latest = item;
      this.show = true;
    },
    iconOf(item) {
      if (item?.kind === "rejected") {
        return "mdi-alert-circle-outline";
      }
      return item?.actor?.startsWith("mcp:") ? "mdi-robot-outline" : "mdi-account-outline";
    },
    timeOf(item) {
      const at = new Date(item.at);
      return Number.isNaN(at.getTime()) ? "" : at.toLocaleTimeString("ja-JP");
    }
  }
};
</script>
