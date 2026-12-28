import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { sel } from "../helpers/mount.js";
import { openProperty, propertyPanelTypes } from "../helpers/property.js";

//input files / output files of the property panel (old Cypress E2E: prop-display, prop-input, prop-reflect,
//transfer-setting). source has neither, viewer has only input files in its own panel.
const fileForms = {
  default: {
    panel: "component_property-in_out_files-panel_title",
    input: "component_property-input_files-list_form",
    output: "component_property-output_files-list_form"
  },
  viewer: {
    panel: "component_property-input_file_setting-panel_title",
    input: "component_property-input_files_viewer-list_form",
    output: null
  }
};
const cases = propertyPanelTypes
  .filter((type)=>{
    return type !== "source";
  })
  .flatMap((type)=>{
    const forms = fileForms[type] || fileForms.default;
    return [
      { type, kind: "input", form: forms.input, panel: forms.panel },
      ...(forms.output ? [{ type, kind: "output", form: forms.output, panel: forms.panel }] : [])
    ];
  });

describe.each(cases)("property panel $kind files ($type)", ({ type, kind, form, panel })=>{
  const event = kind === "input" ? "InputFile" : "OutputFile";
  let wrapper;
  let emit;
  let component;

  /**
   * type a file name into the add field of the list and press enter
   * @param {string} name - file name
   */
  async function addFile(name) {
    const input = wrapper.find(`${sel(form)} ${sel("list_form-add-text_field")} input`);
    await input.setValue(name);
    await input.trigger("change");
    await input.trigger("keyup", { key: "Enter" });
    await flushPromises();
  }
  beforeEach(async ()=>{
    component = makeComponent(type);
    ({ wrapper, emit } = await openProperty(component));
    await wrapper.find(sel(panel)).trigger("click");
    await flushPromises();
  });
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the list form with an add field", ()=>{
    expect(wrapper.find(`${sel(form)} ${sel("list_form-add-text_field")} input`).exists()).toBe(true);
  });
  it("lists an added file and sends it to the server", async ()=>{
    await addFile("testFile");
    expect(wrapper.find(sel(form)).text()).toContain("testFile");
    expect(emit).toHaveBeenCalledWith(`add${event}`, "/proj", component.ID, "testFile", "wf0", SIO.generalCallback);
  });
  it("shows a delete button for an added file and removes it when clicked", async ()=>{
    await addFile("testFile");
    const deleteButton = wrapper.find(`${sel(form)} ${sel("action_row-delete-btn")}`);
    expect(deleteButton.exists()).toBe(true);
    await deleteButton.trigger("click");
    await flushPromises();
    expect(wrapper.find(sel(form)).text()).not.toContain("testFile");
    expect(emit).toHaveBeenCalledWith(`remove${event}`, "/proj", component.ID, "testFile", "wf0", SIO.generalCallback);
  });
});
