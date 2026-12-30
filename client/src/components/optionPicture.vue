/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
<!--
  One option of the AI agent's question as a small graph: which links stay, come and go.
  Components keep their order from left to right and from top to bottom, not their distances.
-->
<template>
  <svg
    :viewBox="`0 0 ${width} ${height}`"
    :width="width"
    :height="height"
    data-cy="option-picture"
  >
    <defs>
      <marker
        v-for="(color, change) in colors"
        :id="`${id}-${change}`"
        :key="change"
        viewBox="0 0 8 8"
        refX="7"
        refY="4"
        markerWidth="7"
        markerHeight="7"
        markerUnits="userSpaceOnUse"
        orient="auto"
      >
        <path
          d="M0,0 L8,4 L0,8 Z"
          :fill="color"
        />
      </marker>
    </defs>
    <g
      v-for="node in placed"
      :key="node.id"
    >
      <rect
        :x="node.left"
        :y="node.top"
        :width="boxWidth"
        :height="boxHeight"
        rx="3"
        fill="none"
        stroke="currentColor"
      />
      <text
        :x="node.left + boxWidth / 2"
        :y="node.top + boxHeight / 2 + 4"
        text-anchor="middle"
        font-size="11"
        fill="currentColor"
      >{{ node.label }}</text>
    </g>
    <path
      v-for="(link, i) in lines"
      :key="i"
      :d="link.d"
      fill="none"
      :stroke="colors[link.change]"
      :stroke-width="link.change === 'kept' ? 1.2 : 2.4"
      :stroke-dasharray="link.change === 'removed' ? '4 3' : null"
      :marker-end="`url(#${id}-${link.change})`"
      :data-change="link.change"
    />
  </svg>
</template>

<script>
"use strict";
const NEAR = 40; //components closer than this are in one column or row
const GAP_X = 14;
const GAP_Y = 30;
const ARC = 14; //room below the last row for a line round a box in between

/**the place in the order of each value, near ones together */
function ranks(values) {
  const sorted = [...values].sort((a, b)=>{
    return a - b;
  });
  const starts = sorted.filter((v, i)=>{
    return i === 0 || v - sorted[i - 1] > NEAR;
  });
  return (v)=>{
    return starts.filter((s)=>{
      return s <= v;
    }).length - 1;
  };
}

export default {
  name: "OptionPicture",
  props: {
    id: { type: String, required: true },
    nodes: { type: Array, required: true },
    links: { type: Array, required: true }
  },
  data: ()=>{
    return { width: 280, boxHeight: 20, colors: { kept: "#888888", added: "#2e9e44", removed: "#e05252" } };
  },
  computed: {
    grid() {
      const column = ranks(this.nodes.map((n)=>{
        return n.x;
      }));
      const row = ranks(this.nodes.map((n)=>{
        return n.y;
      }));
      return this.nodes.map((n)=>{
        return { ...n, column: column(n.x), row: row(n.y) };
      });
    },
    boxWidth() {
      const columns = Math.max(...this.grid.map((n)=>{
        return n.column;
      })) + 1;
      return Math.min(110, (this.width - 2 - GAP_X * (columns - 1)) / columns);
    },
    height() {
      return (Math.max(...this.grid.map((n)=>{
        return n.row;
      })) + 1) * (this.boxHeight + GAP_Y) - GAP_Y + ARC;
    },
    placed() {
      const letters = Math.floor(this.boxWidth / 6.5);
      return this.grid.map((n)=>{
        return { ...n, left: 1 + n.column * (this.boxWidth + GAP_X), top: 1 + n.row * (this.boxHeight + GAP_Y),
          label: n.name.length > letters ? `${n.name.slice(0, letters - 1)}…` : n.name };
      });
    },
    lines() {
      const at = (id)=>{
        return this.placed.find((n)=>{
          return n.id === id;
        });
      };
      return this.links.map(({ from, to, change })=>{
        const a = at(from);
        const b = at(to);
        if (a.row === b.row && b.column - a.column === 1) {
          const y = a.top + this.boxHeight / 2;
          return { change, d: `M${a.left + this.boxWidth},${y} L${b.left},${y}` };
        }
        if (a.row === b.row) {
          const y = a.top + this.boxHeight;
          return { change, d: `M${a.left + this.boxWidth / 2},${y} C${a.left + this.boxWidth / 2},${y + ARC} ${b.left + this.boxWidth / 2},${y + ARC} ${b.left + this.boxWidth / 2},${y}` };
        }
        const x1 = a.left + this.boxWidth / 2;
        const y1 = a.top + this.boxHeight;
        const x2 = b.left + this.boxWidth / 2;
        const y2 = b.top;
        const jump = Math.abs(a.row - b.row) > 1 && a.column === b.column ? this.boxWidth / 2 + GAP_X : 0; //round a box in between
        return { change, d: `M${x1},${y1} C${x1 + jump},${y1 + GAP_Y / 2} ${x2 + jump},${y2 - GAP_Y / 2} ${x2},${y2}` };
      });
    }
  }
};
</script>
