import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { sel } from "../helpers/mount.js";
import { openProperty, propertyPanelTypes } from "../helpers/property.js";

//items of the property panel that every component type has (old Cypress E2E: prop-display, prop-input,
//prop-reflect, name-validation, transfer-setting, close-select-host).
//one test per item is generated for each component type.
describe.each(propertyPanelTypes)("property panel common items (%s)", (type)=>{
  let wrapper;
  let emit;
  let store;
  let component;

  /**
   * close the property panel with the close button
   */
  async function close() {
    await wrapper.find(sel("component_property-close-btn")).trigger("click");
    await flushPromises();
  }
  beforeEach(async ()=>{
    component = makeComponent(type);
    ({ wrapper, emit, store } = await openProperty(component));
  });
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the name of the selected component", ()=>{
    const input = wrapper.find(`${sel("component_property-name-text_field")} input`);
    expect(input.element.value).toBe(component.name);
  });
  it("sends the edited name with updateComponent when the panel is closed", async ()=>{
    await wrapper.find(`${sel("component_property-name-text_field")} input`).setValue("-Test_Task");
    await close();
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ name: "-Test_Task" }), "wf0", SIO.generalCallback);
  });
  it("shows a validation error for a name with forbidden characters", async ()=>{
    await wrapper.find(`${sel("component_property-name-text_field")} input`).setValue("Test*Task");
    await flushPromises();
    //isValidName returns false (no message), so the field only switches to the error state
    expect(wrapper.find(sel("component_property-name-text_field")).classes()).toContain("v-input--error");
  });
  it("shows the description of the selected component", async ()=>{
    wrapper.unmount();
    component = makeComponent(type, { description: "descriptionShown" });
    ({ wrapper, emit } = await openProperty(component));
    const textarea = wrapper.find(`${sel("component_property-description-textarea")} textarea`);
    expect(textarea.element.value).toBe("descriptionShown");
  });
  it("sends the edited description with updateComponent when the panel is closed", async ()=>{
    await wrapper.find(`${sel("component_property-description-textarea")} textarea`).setValue("descriptionTest");
    await close();
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ description: "descriptionTest" }), "wf0", SIO.generalCallback);
  });
  it("shows the property panel for the selected component", ()=>{
    expect(wrapper.find(sel("component_property-property-navigation_drawer")).exists()).toBe(true);
  });
  it("hides the property panel and clears the selection when the close button is clicked", async ()=>{
    await close();
    expect(wrapper.find(sel("component_property-property-navigation_drawer")).exists()).toBe(false);
    expect(store.state.selectedComponent).toBeNull();
  });
});
