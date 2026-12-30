<template>
  <g
    data-cy="component-component_group-g"
    :data-component-id="componentData.ID"
    @click.stop="onClick"
    @dblclick.stop="onDblclick"
    @click.right.prevent.stop="onRightclick"
  >
    <rect
      v-if="isSelected || isInvalid || isCopied || isCut"
      :x="componentPos.x-boxWidth/2-borderWidth"
      :y="componentPos.y-textHeight/2-borderWidth"
      :width="boxWidth + borderWidth*2"
      :height="boxHeight + borderWidth*2"
      fill="transparent"
      :stroke="highlightColor"
      :stroke-width="borderWidth"
      :stroke-dasharray="isCut ? '5,5' : null"
    />
    <rect
      v-if="isMarkedForAgent"
      :x="componentPos.x-boxWidth/2-6"
      :y="componentPos.y-textHeight/2-6"
      :width="boxWidth + 12"
      :height="boxHeight + 12"
      rx="4"
      fill="#ff9800"
      fill-opacity="0.35"
      stroke="#ff9800"
      stroke-width="4"
      pointer-events="none"
      data-cy="component-marked_for_agent-rect"
    />
    <component-header
      :center="componentPos"
      :name="componentData.name"
      :disable="componentData.disable"
      :type="componentData.type"
      :host="componentData.host"
      :use-job-scheduler="componentData.useJobScheduler"
      :state="componentData.state"
      :num-total="componentData.numTotal"
      :num-finished="componentData.numFinished"
      :num-failed="componentData.numFailed"
      :stepnum="componentData.stepnum"
      @drop="onDropToHeader"
    />
    <input-output-file-box
      v-for="(item, i) in inputOutputFiles"
      :key="item.key"
      :center="componentPos"
      :index="i"
      :box-height="boxHeight"
      :output-filename="item.outputFileName"
      :input-filename="item.inputFileName"
      :component-id="componentData.ID"
      @add-file-link="onAddFileLink"
      @remove-file-link="onRemoveFileLink"
    />
    <sub-graph
      v-if="Array.isArray(componentData.descendants)"
      :center="componentPos"
      :box-height="boxHeight"
      :descendants="componentData.descendants"
    />
    <reciever
      v-if="canHaveLink"
      :center="recieverPos"
      :component-id="componentData.ID"
      @click.stop="onRemoveLink"
      @drop.stop="onAddLink"
    />
    <sender
      v-if="canHaveLink"
      :key="`sender-${componentData.ID}`"
      :start="senderPos"
      :else-plug="false"
      :component-id="componentData.ID"
    />
    <sender
      v-if="componentData.type === 'if'"
      :key="`elseSender-${componentData.ID}`"
      :start="elseSenderPos"
      :else-plug="true"
      :component-id="componentData.ID"
    />
  </g>
</template>

<script>
"use strict";
import { mapActions, mapState, mapMutations } from "vuex";
import { agentMarks } from "../../lib/agentMarks.js";
import { startDrag, calcDrag } from "../../lib/dragUtils.js";
import ComponentHeader from "./componentHeader.vue";
import InputOutputFileBox from "./inputOutputFileBox.vue";
import SubGraph from "./subgraph.vue";
import Sender from "./sender.vue";
import Reciever from "./reciever.vue";
import { boxWidth, textHeight, borderWidth } from "../../lib/constants.json";
import { calcRecieverPos, calcNumIOFiles, calcBoxHeight, calcSenderPos, calcElseSenderPos } from "../../lib/utils.js";

export default {
  name: "WheelComponent",
  components: {
    ComponentHeader,
    InputOutputFileBox,
    SubGraph,
    Sender,
    Reciever
  },
  props: {
    componentData: {
      required: true,
      type: Object
    },
    isInvalid: {
      type: Boolean,
      default: false
    },
    isSelected: {
      type: Boolean,
      default: false
    },
    isCopied: {
      type: Boolean,
      default: false
    },
    isCut: {
      type: Boolean,
      default: false
    }
  },
  emits: [
    "drag",
    "dragend",
    "addFileLink",
    "removeFileLink",
    "addLink",
    "removeLink",
    "chdir",
    "openContextMenu",
    "drag-start",
    "drag-end"
  ],
  data() {
    return {
      dragState: null,
      boxWidth,
      textHeight,
      borderWidth
    };
  },
  computed: {
    ...mapState(["currentZoom"]),
    isMarkedForAgent() {
      return agentMarks.ids.includes(this.componentData.ID);
    },
    center() {
      return this.componentPos;
    },
    highlightColor() {
      if (this.isCopied || this.isCut) return "red";
      if (this.isInvalid) return "red";
      if (this.isSelected) return "yellow";
      return "red";
    },
    canHaveLink() {
      return !["source", "storage", "hpciss", "hpcisstar"].includes(this.componentData.type);
    },
    componentPos() {
      return this.componentData.pos;
    },
    boxHeight() {
      return calcBoxHeight(this.componentData);
    },
    numIOFiles() {
      return calcNumIOFiles(this.componentData);
    },
    inputOutputFiles() {
      const rt = Array.from(Array(this.numIOFiles), (_, i)=>{
        return {
          key: i,
          inputFileName: this.componentData.inputFiles && this.componentData.inputFiles[i] ? this.componentData.inputFiles[i].name : undefined,
          outputFileName: this.componentData.outputFiles && this.componentData.outputFiles[i] ? this.componentData.outputFiles[i].name : undefined
        };
      });
      return rt;
    },
    senderPos() {
      return calcSenderPos(this.componentData);
    },
    elseSenderPos() {
      return calcElseSenderPos(this.componentData);
    },
    recieverPos() {
      return calcRecieverPos(this.componentPos);
    }
  },
  mounted() {
    this.$el.addEventListener("mousedown", this.mouseDown);
    const svg = this.$el.closest("svg");
    svg.addEventListener("mousemove", this.mouseMove);
    svg.addEventListener("mouseup", this.mouseUp);
  },
  beforeUnmount() {
    this.$el.removeEventListener("mousedown", this.mouseDown);
    const svg = this.$el.closest("svg");
    if (svg) {
      svg.removeEventListener("mousemove", this.mouseMove);
      svg.removeEventListener("mouseup", this.mouseUp);
    }
  },
  methods: {
    ...mapActions({ commitSelectedComponent: "selectedComponent" }),
    ...mapMutations({ commitIsComponentDragging: "isComponentDragging" }),
    mouseDown(e) {
      e.stopPropagation();
      this.$emit("drag-start");
      this.commitIsComponentDragging(true);
      this.dragState = startDrag(e, this.center);
    },
    mouseMove(e) {
      if (!this.dragState) return;
      const newPos = calcDrag(e, this.dragState);
      if (!newPos) return;
      e.newX = newPos.newX;
      e.newY = newPos.newY;
      this.$emit("drag", e);
    },
    mouseUp(e) {
      this.$emit("drag-end");
      this.commitIsComponentDragging(false);
      if (!this.dragState) return;
      const isClick = e.screenX === this.dragState.startScreenX && e.screenY === this.dragState.startScreenY;
      if (!isClick) {
        this.$emit("dragend", e);
      }
      this.dragState = null;
    },

    onAddFileLink(srcNode, srcName, inputFilename) {
      this.$emit("addFileLink", srcNode, srcName, this.componentData.ID, inputFilename);
    },
    onRemoveFileLink(inputFilename) {
      this.$emit("removeFileLink", this.componentData.ID, inputFilename, false);
    },
    onAddLink(e) {
      this.$emit("addLink", e.detail.componentID, this.componentData.ID, e.detail.isElse);
    },
    onRemoveLink() {
      this.$emit("removeLink", this.componentData.ID, this.componentData.parent);
    },
    onDropToHeader(data) {
      if (data.type === "fsender") {
        this.$emit("addFileLink", data.componentID, data.srcName, this.componentData.ID, data.srcName);
      } else if (data.type === "sender") {
        this.$emit("addLink", data.componentID, this.componentData.ID, data.isElse);
      }
    },
    onClick() {
      this.commitSelectedComponent(this.componentData);
    },
    onDblclick() {
      this.$emit("chdir", this.componentData.ID, this.componentData.type);
    },
    onRightclick(e) {
      this.$emit("openContextMenu", e);
    }
  }
};

</script>
