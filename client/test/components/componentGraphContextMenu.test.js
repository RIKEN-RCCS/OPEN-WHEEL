import { describe, it, expect, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import vuetify from "@/plugins/vuetify.js";
import ComponentGraph from "@/components/componentGraph/componentGraph.vue";
import { stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";
import { makeComponent } from "../helpers/components.js";
import { propertyPanelTypes } from "../helpers/property.js";

//context menu of a component on the workflow graph: delete before the run, clean after it
//(old Cypress E2E: component-delete, clean-component). What the server does is checked by the server tests (T1).

/**
 * mount the graph with one component and open its context menu
 * @param {object} component - component on the graph
 * @returns {Promise<object>} wrapper and emit spy
 */
async function openContextMenu(component) {
  const emit = stubEmitGlobal();
  const store = resetStore({
    projectRootDir: "/proj",
    canvasWidth: 1200,
    canvasHeight: 800,
    currentComponent: { ID: "wf0", type: "workflow", inputFiles: [], outputFiles: [], descendants: [component] }
  });
  const wrapper = mount(ComponentGraph, { attachTo: document.body, global: { plugins: [store, vuetify] } });
  await flushPromises();
  await wrapper.find(`[data-component-id="${component.ID}"]`).trigger("contextmenu", { button: 2, clientX: 150, clientY: 150 });
  await flushPromises();
  return { wrapper, emit };
}

/**
 * labels of the shown context menu
 * @param {object} wrapper - graph wrapper
 * @returns {string[]} labels
 */
function menuLabels(wrapper) {
  return wrapper.findAll("g > text").map((e)=>{
    return e.text();
  })
    .filter((e)=>{
      return ["copy", "cut", "export", "delete", "clean"].includes(e);
    });
}

/**
 * click an item of the context menu
 * @param {object} wrapper - graph wrapper
 * @param {string} label - label of the item
 */
async function clickMenu(wrapper, label) {
  const item = wrapper.findAll("g > text").find((e)=>{
    return e.text() === label;
  });
  await item.trigger("click");
  await flushPromises();
}

describe.each(propertyPanelTypes)("context menu of %s", (type)=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
  });
  it("offers delete before the run, and sends removeNode after the confirmation", async ()=>{
    const component = makeComponent(type, { state: "not-started", pos: { x: 100, y: 100 } });
    let emit;
    ({ wrapper, emit } = await openContextMenu(component));
    expect(menuLabels(wrapper)).toEqual(["copy", "cut", "export", "delete"]);
    await clickMenu(wrapper, "delete");
    const deleteButton = [...document.querySelectorAll(".v-overlay--active .v-btn")].find((e)=>{
      return e.textContent.trim() === "Delete";
    });
    expect(deleteButton).toBeDefined();
    deleteButton.click();
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("removeNode", "/proj", component.ID, "wf0", expect.any(Function));
  });
  it("offers clean after the run, and sends cleanComponent", async ()=>{
    const component = makeComponent(type, { state: "finished", pos: { x: 100, y: 100 } });
    let emit;
    ({ wrapper, emit } = await openContextMenu(component));
    expect(menuLabels(wrapper)).toEqual(["copy", "cut", "export", "clean"]);
    await clickMenu(wrapper, "clean");
    expect(emit).toHaveBeenCalledWith("cleanComponent", "/proj", component.ID, expect.any(Function));
  });
});
