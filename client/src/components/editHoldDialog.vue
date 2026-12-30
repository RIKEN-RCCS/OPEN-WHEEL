/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
<!--
  A save of the property panel that the server refused. The person's input stays
  here until they save it again or discard it. See lib/editHold.js.
-->
<template>
  <v-chip
    v-if="save && later"
    size="small"
    color="warning"
    label
    class="mx-2"
    data-cy="edit-hold-failed-chip"
    @click="later = false"
  >
    保存できていない変更があります
  </v-chip>
  <v-dialog
    :model-value="Boolean(save) && !later"
    persistent
    max-width="720"
  >
    <v-card
      v-if="save"
      :title="`「${save.name}」の変更を保存できませんでした`"
      :text="reason"
      data-cy="edit-hold-failed-dialog"
    >
      <v-table density="compact">
        <thead>
          <tr>
            <th>項目</th>
            <th>あなたの入力</th>
            <th v-if="conflict">
              現在の値
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(value, key) in save.values"
            :key="key"
          >
            <td>{{ key }}</td>
            <td class="text-pre-wrap">
              {{ show(value) }}
            </td>
            <td
              v-if="conflict"
              class="text-pre-wrap"
            >
              {{ key in save.current ? show(save.current[key]) : "（同じ項目の変更なし）" }}
            </td>
          </tr>
        </tbody>
      </v-table>
      <v-card-actions>
        <v-btn
          v-if="save.code !== 'NO_SUCH_COMPONENT'"
          text="あとで"
          @click="later = true"
        />
        <v-spacer />
        <v-btn
          text="入力を破棄"
          data-cy="edit-hold-discard-btn"
          @click="dropSave(save)"
        />
        <v-btn
          v-if="save.code !== 'NO_SUCH_COMPONENT'"
          color="primary"
          :text="conflict ? '自分の入力で上書き' : 'もう一度保存'"
          data-cy="edit-hold-save_again-btn"
          @click="saveAgain(save, conflict)"
        />
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script>
import { dropSave, editHold, saveAgain } from "../lib/editHold.js";

const REASONS = {
  EDIT_CONFLICT: "編集している間に、同じ項目がほかで変更されました。どちらを残すか選んでください。",
  EDIT_IN_PROGRESS: "ほかの画面で編集中です。終わってから、もう一度保存してください。",
  NOT_EDITABLE: "実行中などのため、いまは保存できません。編集できる状態になってから、もう一度保存してください。",
  NO_SUCH_COMPONENT: "この部品は削除されています。必要な内容を控えてから閉じてください。"
};

export default {
  name: "EditHoldDialog",
  data: ()=>{ return { later: false }; },
  computed: {
    save: ()=>{ return editHold.failed[0]; },
    conflict() {
      return this.save?.code === "EDIT_CONFLICT";
    },
    reason() {
      return REASONS[this.save?.code] ?? `サーバーが保存を受け付けませんでした。${this.save?.message ?? ""}`;
    }
  },
  watch: {
    "save.key"() {
      //any other refusal, such as a name already in use, needs no decision here: show only the chip
      this.later = Boolean(this.save) && !(this.save.code in REASONS);
    }
  },
  methods: {
    dropSave,
    saveAgain,
    show(value) {
      return typeof value === "string" ? value : JSON.stringify(value);
    }
  }
};
</script>
