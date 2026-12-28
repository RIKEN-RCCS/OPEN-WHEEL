import { describe, it, expect, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { sel } from "../helpers/mount.js";
import { openProperty } from "../helpers/property.js";

//text fields that only some component types have (old Cypress E2E: prop-display, prop-input, prop-reflect).
//panel: data-cy of the expansion panel that holds the field (null: the basic panel, open by default)
//initial: properties given to the component so that the field is shown
//shown: value set in the component before opening, input: value typed, sent: value expected in updateComponent
const remoteHost = [{ name: "testHost", queue: [] }];
const jobScheduler = { host: "testHost", useJobScheduler: true };
const fields = [
  { type: "for", panel: "loop_set_for-panel_title", field: "start_for-text_field", prop: "start", shown: 1, input: "3", sent: 3 },
  { type: "for", panel: "loop_set_for-panel_title", field: "end_for-text_field", prop: "end", shown: 2, input: "5", sent: 5 },
  { type: "for", panel: "loop_set_for-panel_title", field: "step_for-text_field", prop: "step", shown: 1, input: "2", sent: 2 },
  { type: "for", panel: "loop_set_for-panel_title", field: "keep_for-text_field", prop: "keep", shown: 1, input: "4", sent: 4 },
  { type: "foreach", panel: "loop_set_foreach-panel_title", field: "keep_foreach-text_field", prop: "keep", shown: 1, input: "4", sent: 4 },
  { type: "while", panel: "condition-setting_title", field: "keep_while-text_field", prop: "keep", shown: 1, input: "4", sent: 4 },
  { type: "bulkjobTask", panel: "bulijob_task-panel_title", field: "start_bulkjob-text_field", prop: "startBulkNumber", initial: { usePSSettingFile: false }, shown: 1, input: "3", sent: 3 },
  { type: "bulkjobTask", panel: "bulijob_task-panel_title", field: "end_bulkjob-text_field", prop: "endBulkNumber", initial: { usePSSettingFile: false }, shown: 2, input: "5", sent: 5 },
  { type: "storage", panel: null, field: "directory_path-text_field", prop: "storagePath", shown: "/shown", input: "/tmp/storage", sent: "/tmp/storage" },
  { type: "hpciss", panel: null, field: "directory_path-text_field", prop: "storagePath", shown: "/shown", input: "/tmp/storage", sent: "/tmp/storage" },
  { type: "hpcisstar", panel: null, field: "directory_path-text_field", prop: "storagePath", shown: "/shown", input: "/tmp/storage", sent: "/tmp/storage" },
  { type: "hpciss", panel: null, field: "memo-textarea", prop: "memo", shown: "shownMemo", input: "testMemo", sent: "testMemo" },
  { type: "hpcisstar", panel: null, field: "memo-textarea", prop: "memo", shown: "shownMemo", input: "testMemo", sent: "testMemo" },
  { type: "task", panel: "advanced-panel_title", field: "number_or_retry-text_field", prop: "retry", shown: 1, input: "3", sent: "3" },
  { type: "stepjobTask", panel: "stepjob_task-panel_title", field: "dependency_form-text_field", prop: "dependencyForm", initial: { useDependency: true }, shown: "sd=ec==0", input: "sd=ec==1", sent: "sd=ec==1" },
  { type: "task", panel: null, field: "submit_option-text_field", prop: "submitOption", initial: jobScheduler, shown: "-shown", input: "-q test", sent: "-q test" },
  { type: "stepjob", panel: null, field: "submit_option-text_field", prop: "submitOption", initial: jobScheduler, shown: "-shown", input: "-q test", sent: "-q test" },
  { type: "bulkjobTask", panel: null, field: "submit_option-text_field", prop: "submitOption", initial: jobScheduler, shown: "-shown", input: "-q test", sent: "-q test" }
];

describe.each(fields)("property panel $field ($type)", ({ type, panel, field, prop, initial = {}, shown, input, sent })=>{
  const dataCy = `component_property-${field}`;
  let wrapper;
  let emit;
  let component;

  /**
   * open the property panel for a component of this case, and the expansion panel that holds the field
   * @param {object} values - properties of the component
   * @returns {Promise<object>} the input or textarea element of the field
   */
  async function open(values) {
    component = makeComponent(type, { ...initial, ...values });
    ({ wrapper, emit } = await openProperty(component, { state: { remoteHost } }));
    if (panel) {
      await wrapper.find(sel(`component_property-${panel}`)).trigger("click");
      await flushPromises();
    }
    return wrapper.find(`${sel(dataCy)} input, ${sel(dataCy)} textarea`);
  }
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the value of the component", async ()=>{
    const element = await open({ [prop]: shown });
    expect(element.exists()).toBe(true);
    expect(element.element.value).toBe(String(shown));
  });
  it("sends the entered value with updateComponent when the panel is closed", async ()=>{
    const element = await open({});
    await element.setValue(input);
    await wrapper.find(sel("component_property-close-btn")).trigger("click");
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ [prop]: sent }), "wf0", SIO.generalCallback);
  });
});
