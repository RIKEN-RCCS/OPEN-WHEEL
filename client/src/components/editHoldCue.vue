/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
<!--
  Who is editing the component, in the free space of the
  property panel's first row. It must not move the fields below it.
  See lib/editHold.js.
-->
<template>
  <div
    v-if="text"
    class="d-flex align-center flex-grow-1 mx-2 pl-2 rounded text-caption bg-amber-lighten-4"
    style="min-width: 0; line-height: 1.35;"
    role="status"
    data-cy="edit-hold-cue"
  >
    <span class="flex-grow-1">{{ text }}</span>
    <v-btn
      v-if="mine"
      size="small"
      variant="text"
      text="取り消す"
      data-cy="edit-hold-cancel-btn"
      @click="cancelEdit"
    />
  </div>
</template>

<script>
import { cancelEdit, editHold } from "../lib/editHold.js";

export default {
  name: "EditHoldCue",
  props: {
    componentId: { type: String, default: null }
  },
  computed: {
    mine() {
      return editHold.id === this.componentId && ["held", "ended"].includes(editHold.status);
    },
    text() {
      if (this.mine) {
        return editHold.status === "held"
          ? "編集中です。閉じると保存します。それまで AI の変更は保留します。"
          : "しばらく入力がないため、保留を終えました。入力すると、もう一度保留します。";
      }
      return editHold.others.includes(this.componentId) ? "ほかの画面で編集中です。終わるまで変更できません。" : "";
    }
  },
  methods: { cancelEdit }
};
</script>
