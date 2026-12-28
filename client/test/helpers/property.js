import { expect } from "vitest";
import { flushPromises, DOMWrapper } from "@vue/test-utils";
import ComponentProperty from "@/components/componentProperty.vue";
import { mountInApp, sel, stubEmitGlobal } from "./mount.js";
import { resetStore } from "./store.js";

//component types that have their own E2E spec under test/cypress/e2e/components
export const propertyPanelTypes = [
  "task", "if", "workflow", "parameterStudy", "for", "while", "foreach", "source",
  "viewer", "storage", "hpciss", "hpcisstar", "stepjob", "stepjobTask", "bulkjobTask"
];

/**
 * mount the property panel and open it for the given component, as clicking it on the graph does
 * @param {object} component - component to select
 * @param {object} [options] - options
 * @param {object} [options.handlers] - replies to emitGlobal requests (see stubEmitGlobal)
 * @param {object} [options.state] - additional store state
 * @returns {Promise<object>} wrapper, store and emit spy
 */
export async function openProperty(component, { handlers = {}, state = {} } = {}) {
  const emit = stubEmitGlobal({
    getFileList: ()=>{
      return [];
    },
    ...handlers
  });
  const store = resetStore({
    projectRootDir: "/proj",
    rootComponentID: "wf0",
    currentComponent: { ID: "wf0", type: "workflow", descendants: [component] },
    componentPath: { wf0: "./", [component.ID]: `./${component.name}` },
    remoteHost: [],
    ...state
  });
  const wrapper = await mountInApp(ComponentProperty, { store });
  //the panel opens when selectedComponent changes (watcher), as in the application
  await store.dispatch("selectedComponent", component);
  await flushPromises();
  return { wrapper, store, emit };
}

/**
 * open the menu of a v-select or v-combobox and click one of its items
 * @param {object} wrapper - wrapper of the application
 * @param {string} dataCy - data-cy of the v-select or v-combobox
 * @param {string} text - text of the item to choose
 */
export async function choose(wrapper, dataCy, text) {
  //the select may be in a dialog, which is teleported out of the wrapper
  const field = wrapper.find(`${sel(dataCy)} .v-field`);
  await (field.exists() ? field : new DOMWrapper(document.querySelector(`${sel(dataCy)} .v-field`))).trigger("mousedown");
  await flushPromises();
  //the menu is teleported to the overlay container under body
  const item = [...document.querySelectorAll(".v-overlay-container .v-list-item")].find((e)=>{
    return e.textContent.trim() === text;
  });
  expect(item, `menu item ${text}`).toBeDefined();
  item.click();
  await flushPromises();
}

/**
 * close the property panel with the close button
 * @param {object} wrapper - wrapper of the application
 */
export async function closeProperty(wrapper) {
  await wrapper.find(sel("component_property-close-btn")).trigger("click");
  await flushPromises();
}
