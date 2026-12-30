/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
<!--
  The person writes to the connected AI agent, marks components with a box, and
  answers the agent's question with one click. Server side: server/app/mcp/personMessage.js.
  The graph itself is not changed: the box lies above it and asks which component groups it touches,
  and a click with Ctrl is taken before the graph sees it.
-->
<template>
  <v-btn
    v-if="ready"
    size="small"
    variant="outlined"
    class="mx-2"
    :color="question ? 'warning' : unread || suggestions ? 'primary' : undefined"
    :text="news"
    data-cy="agent-message-open-btn"
    @click="toggle"
  />
  <Teleport to="body">
    <v-card
      v-if="open"
      :class="['agent-message-panel', { 'agent-message-docked': !floating, 'agent-message-small': small }]"
      :style="floating ? { left: `${floating.left}px`, top: `${floating.top}px` } : {}"
      elevation="8"
      data-cy="agent-message-panel"
    >
      <v-card-title
        :class="['d-flex text-subtitle-1 agent-message-title', small && question ? 'bg-warning' : small && (unread || suggestions) ? 'bg-primary' : '']"
        data-cy="agent-message-title"
        @pointerdown="grab"
        @pointermove="drag"
        @pointerup="grabbed = null"
        @pointercancel="grabbed = null"
      >
        {{ small ? news : "AI と話す" }}
        <v-spacer />
        <v-btn
          v-if="floating"
          icon="mdi-dock-right"
          size="x-small"
          variant="text"
          title="右端に戻す"
          data-cy="agent-message-dock-btn"
          @click="floating = null"
        />
        <v-btn
          :icon="small ? 'mdi-window-maximize' : 'mdi-window-minimize'"
          size="x-small"
          variant="text"
          :title="small ? '元に戻す' : '最小化'"
          data-cy="agent-message-minimize-btn"
          @click="small ? show() : small = true"
        />
        <v-btn
          icon="mdi-close"
          size="x-small"
          variant="text"
          aria-label="閉じる"
          data-cy="agent-message-close-btn"
          @click="open = false"
        />
      </v-card-title>
      <v-card-text
        ref="talk"
        class="agent-message-talk"
        data-cy="agent-message-talk"
      >
        <p
          v-if="talk.length === 0"
          class="text-caption"
        >
          AI への頼みごとを、下に書いて送ってください。
        </p>
        <div
          v-for="entry in talk"
          :key="entry.key"
          :class="['agent-message-entry', `agent-message-from-${entry.from}`]"
          data-cy="agent-message-entry"
        >
          <span class="text-caption">{{ entry.from === "ai" ? "AI" : "あなた" }}</span>
          <agent-chat-text
            :text="entry.text"
            :markdown="entry.from === 'ai'"
          />
          <div
            v-if="entry.components?.length"
            class="text-caption"
          >
            選んだ部品：{{ entry.components.map((c)=>c.path.split("/").pop()).join("、") }}
          </div>
          <div
            v-if="entry.files?.length"
            class="text-caption"
          >
            添付：{{ entry.files.map((f)=>f.filename.split("/").pop()).join("、") }}
          </div>
        </div>
      </v-card-text>
      <v-card-text
        v-if="question"
        class="pb-0 agent-message-choices"
      >
        <v-btn
          v-for="(option, choice) in question.options"
          :key="choice"
          block
          variant="outlined"
          class="mb-2 agent-message-option"
          data-cy="agent-message-option-btn"
          @click="answer(choice)"
        >
          <span>
            {{ choice + 1 }}. {{ option }}
            <option-picture
              v-if="question.pictures"
              :id="`option-${choice}`"
              class="d-block mt-1 mb-1"
              v-bind="question.pictures[choice]"
            />
          </span>
        </v-btn>
      </v-card-text>
      <v-card-text
        v-if="question?.pictures"
        class="text-caption py-0 flex-grow-0"
      >
        緑：つなぐ、赤の点線：外す
      </v-card-text>
      <v-card-text class="agent-message-write">
        <div
          v-if="suggestions && !question"
          class="mb-2"
          data-cy="agent-message-suggestions"
        >
          <span class="text-caption">AI の提案</span>
          <v-btn
            v-for="(label, choice) in suggestions.labels"
            :key="choice"
            block
            size="small"
            variant="tonal"
            color="primary"
            class="mb-1 agent-message-option"
            data-cy="agent-message-suggestion-btn"
            @click="take(choice)"
          >
            {{ label }}
          </v-btn>
        </div>
        <v-textarea
          v-model="text"
          rows="2"
          auto-grow
          max-rows="6"
          maxlength="1000"
          density="compact"
          variant="outlined"
          hide-details
          :placeholder="question ? '選ぶ代わりに、言葉で答えることもできます' : '例：この順番を入れ替えてください'"
          data-cy="agent-message-text"
          @keydown.stop
        />
        <div class="my-2">
          <v-chip
            v-for="c in marked"
            :key="c.id"
            size="small"
            closable
            class="mr-1 mb-1"
            data-cy="agent-message-marked-chip"
            @click:close="marked = marked.filter((e)=>e.id !== c.id)"
          >
            {{ c.name }}
          </v-chip>
          <v-chip
            v-for="f in files"
            :key="f.key"
            size="small"
            closable
            prepend-icon="mdi-paperclip"
            class="mr-1 mb-1"
            data-cy="agent-message-file-chip"
            @click:close="files = files.filter((e)=>e.key !== f.key)"
          >
            {{ f.name ?? `${f.wanted}（送信中）` }}
          </v-chip>
        </div>
        <div
          v-if="relinked.length > 0 && !(suggestions && !question)"
          class="mb-2"
        >
          <v-btn
            size="small"
            variant="outlined"
            color="primary"
            text="似た所も同じように直して"
            :disabled="sending"
            data-cy="agent-message-same-btn"
            @click="sendSame"
          />
          <v-chip
            size="small"
            closable
            class="ml-2"
            data-cy="agent-message-relinked-chip"
            @click:close="relinked = []"
          >
            接続の変更：{{ relinked.length }}件
          </v-chip>
        </div>
        <div class="d-flex">
          <v-btn
            size="small"
            variant="outlined"
            :color="boxing ? 'primary' : undefined"
            :text="boxing ? '図の上を囲んでください' : '図を囲んで選ぶ'"
            data-cy="agent-message-box-btn"
            @click="boxing ? stopBox() : startBox()"
          />
          <v-btn
            icon="mdi-paperclip"
            size="x-small"
            variant="text"
            class="ml-1"
            title="ファイルを添付"
            data-cy="agent-message-attach-btn"
            @click="$refs.file.click()"
          />
          <input
            ref="file"
            type="file"
            multiple
            class="d-none"
            data-cy="agent-message-file-input"
            @change="attach"
          >
          <v-spacer />
          <v-btn
            size="small"
            color="primary"
            text="送る"
            :disabled="sending || files.some((f)=>!f.name) || (!text.trim() && marked.length === 0 && files.length === 0)"
            data-cy="agent-message-send-btn"
            @click="send(text, [])"
          />
        </div>
        <p
          v-if="note"
          class="mt-2 mb-0"
          role="status"
          data-cy="agent-message-note"
        >
          {{ note }}
        </p>
      </v-card-text>
    </v-card>
    <div
      v-if="boxing && area"
      class="agent-message-area"
      :style="place(area)"
      data-cy="agent-message-area"
      @pointerdown.prevent="begin"
      @pointermove="move"
      @pointerup="finish"
      @pointercancel="stopBox"
    >
      <div
        v-if="box"
        class="agent-message-box"
        :style="place(inArea(box))"
      />
    </div>
  </Teleport>
</template>

<script>
"use strict";
import { agentMarks } from "../lib/agentMarks.js";
import { MAX_TEXT, sameElsewhere } from "../lib/agentMessage.js";
import { propWidth } from "../lib/componentSizes.json";
import SIO from "../lib/socketIOWrapper.js";
import agentChatText from "./agentChatText.vue";
import optionPicture from "./optionPicture.vue";

const MAX_MARKED = 100;
const MAX_FILES = 10;
const WIDTH = 360; //as in the style below
let entries = 0;

/**its own key, so that an unfolded message stays unfolded when older ones leave the list */
function withKey(entry) {
  return { ...entry, key: ++entries };
}
const LINK_EDITS = ["addLink", "removeLink", "removeAllLink", "addFileLink", "removeFileLink"];

const FAILED = {
  NO_SUCH_COMPONENT: "選んだ部品が、もうありません。選び直してください。",
  NO_SUCH_FILE: "添付したファイルが、もうありません。添付し直してください。",
  NOT_FOUND: "このプロジェクトは、閉じられたか、名前が変わりました。",
  TOO_MANY_WAITING: "AI がまだ読んでいない依頼が多すぎます。AI エージェントが受け取ってから、送り直してください。"
};

export default {
  name: "AgentMessagePanel",
  components: { agentChatText, optionPicture },
  data: ()=>{
    return { propWidth, ready: false, open: false, small: false, floating: null, grabbed: null, talk: [], given: 0, unread: false, text: "", marked: [], files: [], sent: [], relinked: [], suggestions: null, note: "", sending: false, waiting: 0, question: null, boxing: false, area: null, from: null, box: null, kept: [], places: [], touched: [] };
  },
  computed: {
    hidden() {
      return !this.open || this.small;
    },

    /**on the button in the tool bar, and on the title line while the window is minimised */
    news() {
      if (this.question)
        return "AI からの質問";
      if (this.unread)
        return "AI からの返事";
      return this.suggestions && this.hidden ? `AI の提案 ${this.suggestions.labels.length}件` : "AI と話す";
    },

    /**framed on the graph: what the box touches while it is drawn, what is chosen, and what was sent until the AI has it */
    framed() {
      return [...(this.from ? this.touched : this.marked), ...this.sent].map((c)=>{
        return c.id;
      });
    }
  },
  watch: {
    framed(ids) {
      agentMarks.ids = ids;
    }
  },
  mounted() {
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("resize", this.stopBox);
    window.addEventListener("resize", this.keepInside);
    window.addEventListener("mousedown", this.pick, true);
    window.addEventListener("click", this.pick, true);
  },
  beforeUnmount() {
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("resize", this.stopBox);
    window.removeEventListener("resize", this.keepInside);
    window.removeEventListener("mousedown", this.pick, true);
    window.removeEventListener("click", this.pick, true);
    agentMarks.ids = [];
  },
  methods: {

    /**called by Workflow.vue once the connection to the server exists */
    start(onSIO) {
      onSIO("agentQuestion", this.showQuestion);
      onSIO("agentSuggestions", (offer)=>{
        this.suggestions = offer;
        this.showLast();
      });
      onSIO("agentTalk", (entry)=>{
        this.talk = [...this.talk, withKey(entry)].slice(-100);
        this.unread = this.unread || (entry.from === "ai" && this.hidden);
        this.showLast();
      });
      onSIO("agentFileStored", ({ key, name })=>{
        const file = this.files.find((f)=>{
          return f.key === key;
        });
        if (!file)
          return;
        if (name) {
          this.files = this.files.map((f)=>{
            return f.key === key ? { ...f, name } : f;
          });
          return;
        }
        this.files = this.files.filter((f)=>{
          return f.key !== key;
        });
        this.note = `${file.wanted} は、添付できませんでした。計算の実行中か、WHEEL が使う名前のファイルです。`;
      });
      onSIO("agentMessageGiven", (numbers)=>{
        this.given = Math.max(this.given, ...numbers);
        this.noteGiven();
      });
      const ask = ()=>{
        SIO.emitGlobal("getAgentQuestion", {}, (r)=>{
          if (r?.ok)
            this.showQuestion(r.question);
        });
        SIO.emitGlobal("getAgentTalk", {}, (r)=>{
          if (!r?.ok)
            return;
          this.ready = true;
          this.talk = r.talk.map(withKey);
          this.given = r.given;
          this.suggestions = r.suggestions;
          this.noteGiven();
          this.showLast();
        });
      };
      onSIO("connect", ask);
      ask();
    },
    toggle() {
      if (this.hidden)
        this.show();
      else
        this.open = false;
    },
    show() {
      this.open = true;
      this.small = false;
      this.unread = false;
      this.showLast();
    },

    /**the title line is the handle; its buttons are not */
    grab(e) {
      if (e.button !== 0 || e.target.closest("button"))
        return;
      const { left, top } = e.currentTarget.closest(".agent-message-panel").getBoundingClientRect();
      e.currentTarget.setPointerCapture(e.pointerId);
      this.grabbed = { x: e.clientX, y: e.clientY, left, top };
    },
    drag(e) {
      const g = this.grabbed;
      if (!g || (!this.floating && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5))
        return;
      this.floating = { left: g.left + e.clientX - g.x, top: g.top + e.clientY - g.y };
      this.keepInside();
    },
    keepInside() {
      if (!this.floating)
        return;
      const { left, top } = this.floating;
      this.floating = { left: Math.max(0, Math.min(left, window.innerWidth - WIDTH)), top: Math.max(0, Math.min(top, window.innerHeight - 48)) };
    },
    showLast() {
      this.$nextTick(()=>{
        const list = this.$refs.talk?.$el;
        if (list)
          list.scrollTop = list.scrollHeight;
      });
    },

    /**The news that the AI has the message can arrive before the answer to sending it. */
    noteGiven() {
      if (this.waiting && this.given >= this.waiting) {
        this.waiting = 0;
        this.sent = [];
        this.note = "AI が受け取りました。";
      }
    },
    showQuestion(question) {
      this.question = question;
      if (question) {
        this.stopBox();
        this.open = true;
        this.note = "";
        this.unread = this.small;
        this.showLast();
      }
    },
    answer(choice) {
      SIO.emitGlobal("answerAgentQuestion", { id: this.question.id, choice }, (r)=>{
        this.note = r?.accepted ? "答えを AI に渡しました。" : "この質問は、もう閉じています。";
      });
      this.question = null;
    },

    /**What the person has just re-linked by mouse says more than words. */
    onRevision({ actor, op, revision }) {
      if (actor === "gui" && LINK_EDITS.includes(op))
        this.relinked = [...this.relinked, revision].slice(-20);
    },
    take(choice) {
      SIO.emitGlobal("takeAgentSuggestion", { id: this.suggestions.id, choice }, (r)=>{
        if (!r?.number) {
          this.note = FAILED[r?.code] ?? "この提案は、もう古くなっています。";
          return;
        }
        this.waiting = r.number;
        this.relinked = [];
        this.note = "AI に頼みました。";
        this.noteGiven();
      });
    },

    /**through WHEEL's own upload; the server answers with "agentFileStored" */
    attach(e) {
      const chosen = [...e.target.files];
      e.target.value = "";
      this.note = this.files.length + chosen.length > MAX_FILES ? `添付できるのは、${MAX_FILES} 個までです。` : "";

      for (const file of chosen.slice(0, MAX_FILES - this.files.length)) {
        const key = `f${++entries}`;
        this.files = [...this.files, { key, wanted: file.name, name: null }];
        file.meta = { chatFile: key, orgName: file.name };
        SIO.submitFile(file);
      }
    },
    sendSame() {
      const request = sameElsewhere(this.text);
      if (request)
        this.send(request, this.relinked);
      else
        this.note = `長すぎます。このボタンで送る時は、${MAX_TEXT - sameElsewhere("").length - 1} 文字までにしてください。`;
    },
    send(text, relinked) {
      this.sending = true;
      const components = this.marked.map((c)=>{
        return c.id;
      });
      const files = this.files.map((f)=>{
        return f.name;
      });
      SIO.emitGlobal("sendAgentMessage", { text, components, relinked, files }, (r)=>{
        this.sending = false;
        if (!r?.ok) {
          this.note = FAILED[r?.code] ?? "送れませんでした。もう一度お試しください。";
          return;
        }
        this.waiting = r.number;
        this.sent = [...this.sent, ...this.marked];
        this.note = "送りました。AI は、次に WHEEL を使うときに読みます。";
        this.noteGiven();
        this.text = "";
        this.marked = [];
        this.files = [];
        if (relinked.length > 0)
          this.relinked = [];
      });
    },
    startBox() {
      const svg = document.getElementById("component-graph-svg");
      if (!svg) {
        this.note = "グラフの表示に切り替えてから、囲んでください。";
        return;
      }
      const { left, top, right, bottom } = svg.getBoundingClientRect();
      this.area = { left, top, right, bottom };
      this.boxing = true;
    },
    stopBox() {
      this.boxing = false;
      this.box = null;
      this.from = null;
      this.touched = [];
    },
    onKey(e) {
      if (e.key === "Escape")
        this.stopBox();
    },
    begin(e) {
      e.currentTarget.setPointerCapture(e.pointerId);
      this.from = { x: e.clientX, y: e.clientY };
      this.kept = e.ctrlKey || e.metaKey ? this.marked : [];
      //measured once: the frames that appear while drawing must not make a component larger
      this.places = [...document.querySelectorAll("#component-graph-svg g[data-component-id]")].map((g)=>{
        return { id: g.dataset.componentId, r: g.getBoundingClientRect() };
      });
      this.move(e);
    },

    /**A component that the box only touches counts, too: nobody has to draw exactly. */
    move(e) {
      if (!this.from)
        return;
      const { x, y } = this.from;
      const b = { left: Math.min(x, e.clientX), top: Math.min(y, e.clientY), right: Math.max(x, e.clientX), bottom: Math.max(y, e.clientY) };
      this.box = b;
      const found = this.places.filter(({ id, r })=>{
        return r.left <= b.right && r.right >= b.left && r.top <= b.bottom && r.bottom >= b.top
          && !this.kept.some((c)=>{
            return c.id === id;
          });
      }).map(({ id })=>{
        return { id, name: this.nameOf(id) };
      });
      this.touched = [...this.kept, ...found].slice(0, MAX_MARKED);
    },
    finish(e) {
      this.move(e);
      const drawn = this.from !== null;
      const touched = this.touched;
      this.stopBox();
      if (!drawn)
        return;
      this.marked = touched;
      this.note = touched.length === 0 ? "囲んだ中に、部品がありません。" : "";
    },

    /**Ctrl (or Command) and a click add a component or take it away; the graph does not see this click */
    pick(e) {
      if (!this.ready || e.button !== 0 || !(e.ctrlKey || e.metaKey))
        return;
      const id = e.target.closest?.("#component-graph-svg g[data-component-id]")?.dataset.componentId;
      if (!id)
        return;
      e.stopPropagation();
      if (e.type !== "click")
        return;
      this.show();
      this.note = "";
      const rest = this.marked.filter((c)=>{
        return c.id !== id;
      });
      this.marked = rest.length < this.marked.length ? rest : [...rest, { id, name: this.nameOf(id) }].slice(0, MAX_MARKED);
    },
    nameOf(id) {
      const found = this.$store.state.currentComponent?.descendants?.find((c)=>{
        return c.ID === id;
      });
      return found?.name ?? id;
    },
    inArea(b) {
      const { left, top } = this.area;
      return { left: b.left - left, top: b.top - top, right: b.right - left, bottom: b.bottom - top };
    },
    place({ left, top, right, bottom }) {
      return { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` };
    }
  }
};
</script>

<style>
/* a tall chat at the right edge: the talk above, the input at the bottom */
.agent-message-panel {
  position: fixed !important;
  display: flex !important;
  flex-direction: column;
  height: min(560px, 100vh - 16px);
  width: 360px;
  z-index: 1010;
}
.agent-message-docked {
  right: 0;
  top: 112px;
  bottom: 0;
  height: auto;
}
.agent-message-small {
  height: auto;
  bottom: auto;
}
.agent-message-small > :not(.agent-message-title) {
  display: none !important;
}
.agent-message-title {
  cursor: move;
  touch-action: none;
  user-select: none;
}
/* beside the properties of a component, not over them */
body:has([data-cy="component_property-property-navigation_drawer"]) .agent-message-docked {
  right: calc(v-bind(propWidth) * 1px);
}
/* the notices of changes appear at the lower right */
body:has(.agent-message-docked:not(.agent-message-small)) .v-snackbar {
  padding-right: 360px;
}
.agent-message-panel > .v-card-title,
.agent-message-panel > .agent-message-write {
  flex: none;
}
.agent-message-talk {
  display: flex;
  flex: 1 1 0 !important;
  flex-direction: column;
  min-height: 80px;
  overflow-y: auto;
}
.agent-message-talk > :first-child {
  margin-top: auto; /* a short talk stands at the bottom, next to the input */
}
.agent-message-choices {
  flex: 0 1 auto !important;
  min-height: 0;
  overflow-y: auto;
}
.agent-message-entry {
  width: fit-content;
  max-width: 85%;
  margin-bottom: 8px;
  padding: 4px 10px;
  border: 1px solid rgba(var(--v-theme-on-surface), 0.25);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
.agent-message-from-person {
  margin-left: auto;
  background: rgba(var(--v-theme-primary), 0.12);
}
.agent-message-option {
  height: auto !important;
  min-height: 36px;
  text-transform: none;
}
.agent-message-option .v-btn__content {
  padding: 6px 0;
  white-space: normal;
}
.agent-message-area {
  position: fixed;
  z-index: 1005;
  cursor: crosshair;
  touch-action: none;
  overflow: hidden;
}
.agent-message-box {
  position: absolute;
  border: 2px dashed rgb(var(--v-theme-primary));
  background: rgba(var(--v-theme-primary), 0.15);
}
</style>
