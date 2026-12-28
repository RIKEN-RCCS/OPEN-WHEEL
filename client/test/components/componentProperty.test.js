import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import ComponentProperty from "@/components/componentProperty.vue";
import { mountInApp, sel, stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";
import { makeComponent } from "../helpers/components.js";

/**
 * mount the property panel and open it for the given component, as clicking it on the graph does
 * @param {object} component - component to select
 * @returns {Promise<object>} wrapper, store and emit spy
 */
async function openProperty(component) {
  const emit = stubEmitGlobal({ getFileList: ()=>{
    return [];
  } });
  const store = resetStore({
    projectRootDir: "/proj",
    rootComponentID: "wf0",
    currentComponent: { ID: "wf0", type: "workflow", descendants: [component] },
    componentPath: { wf0: "./", [component.ID]: `./${component.name}` },
    remoteHost: []
  });
  const wrapper = await mountInApp(ComponentProperty, { store });
  //the panel opens when selectedComponent changes (watcher), as in the application
  await store.dispatch("selectedComponent", component);
  await flushPromises();
  return { wrapper, store, emit };
}

describe("component property panel (foreach)", ()=>{
  let wrapper;
  let emit;
  let component;
  beforeEach(async ()=>{
    component = makeComponent("foreach", { name: "foreach0" });
    ({ wrapper, emit } = await openProperty(component));
  });
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the name of the selected component", ()=>{
    const input = wrapper.find(`${sel("component_property-name-text_field")} input`);
    expect(input.element.value).toBe("foreach0");
  });
  it("shows a validation error for a name with forbidden characters", async ()=>{
    await wrapper.find(`${sel("component_property-name-text_field")} input`).setValue("-Test*Task");
    await flushPromises();
    //isValidName returns false (no message), so the field only switches to the error state
    expect(wrapper.find(sel("component_property-name-text_field")).classes()).toContain("v-input--error");
  });
  it("opens the foreach panel and shows the index list form", async ()=>{
    await wrapper.find(sel("component_property-loop_set_foreach-panel_title")).trigger("click");
    await flushPromises();
    expect(wrapper.find(sel("component_property-index_foreach-list_form")).exists()).toBe(true);
  });
  it("sends the edited description with updateComponent when the panel is closed", async ()=>{
    await wrapper.find(`${sel("component_property-description-textarea")} textarea`).setValue("descriptionTest");
    await wrapper.find(sel("component_property-close-btn")).trigger("click");
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ description: "descriptionTest" }), "wf0", SIO.generalCallback);
  });
  it("does not send updateComponent when nothing was changed", async ()=>{
    await wrapper.find(sel("component_property-close-btn")).trigger("click");
    await flushPromises();
    expect(emit).not.toHaveBeenCalledWith("updateComponent", expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything());
  });
});
