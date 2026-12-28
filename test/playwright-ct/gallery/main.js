/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
/*global window*/
//gallery page of the T3 component tests (documentMD/design/testing.md).
//Playwright's mount(storyId, props) opens this page and calls window.mount({ story, props }).
//A story id is "<file name without .story.js>/<export name>", e.g. "dialogs/ImportDialog".
import { createApp, h } from "vue";
import { VApp, VMain } from "vuetify/components";
import vuetify from "@/plugins/vuetify.js";
import store from "@/store/index.js";

const modules = import.meta.glob("../stories/*.story.js", { eager: true });
const stories = new Map();
for (const [file, module] of Object.entries(modules)) {
  const name = file.replace(/^.*\//, "").replace(/\.story\.js$/, "");
  for (const [exportName, story] of Object.entries(module)) {
    stories.set(`${name}/${exportName}`, story);
  }
}

let app = null;

window.unmount = async ()=>{
  if (app) {
    app.unmount();
    app = null;
  }
};

window.mount = async ({ story, props })=>{
  const component = stories.get(story);
  if (!component) {
    throw new Error(`unknown story: ${story} (known: ${[...stories.keys()].join(", ")})`);
  }
  await window.unmount();
  app = createApp({
    render: ()=>{
      return h(VApp, null, {
        default: ()=>{
          return h(VMain, null, {
            default: ()=>{
              return h(component, props || {});
            }
          });
        }
      });
    }
  });
  app.use(vuetify).use(store);
  app.mount("#root");
};
