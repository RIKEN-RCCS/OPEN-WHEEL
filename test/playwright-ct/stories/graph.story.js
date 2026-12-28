/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//stories of the parts of the workflow graph (T3). The story id is "graph/<export name>".
import { defineComponent, h } from "vue";
import contextMenu from "@/components/componentGraph/contextMenu.vue";

//the right click menu of a component (the labels did not start at the left edge, and Vue warned)
export const ContextMenu = defineComponent({
  setup() {
    return ()=>{
      return h("svg", { width: 400, height: 300 }, [
        h(contextMenu, {
          x: 20,
          y: 20,
          items: [
            { label: "copy", event: "copy" },
            { label: "cut", event: "cut" },
            { label: "delete", event: "delete" }
          ]
        })
      ]);
    };
  }
});
