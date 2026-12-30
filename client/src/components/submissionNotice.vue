/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
<!--
  At the top of a component's property panel, why its job was not submitted, or that
  this is not known, with the answer of the submit command (server: app/mcp/submission.js).
-->
<template>
  <div
    v-if="submission?.message"
    class="px-4 py-2 text-caption bg-amber-lighten-4"
    role="status"
    data-cy="submission-notice"
  >
    <div>{{ submission.message }}</div>
    <div
      v-if="submission.output"
      style="font-family: monospace; overflow-wrap: anywhere"
    >
      投入コマンドの答え: {{ submission.output }}
    </div>
  </div>
</template>

<script>
export default {
  name: "SubmissionNotice",
  props: {
    submission: { type: Object, default: null }
  }
};
</script>
