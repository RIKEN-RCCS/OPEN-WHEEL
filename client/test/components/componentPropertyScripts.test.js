import { describe, it, expect, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { sel } from "../helpers/mount.js";
import { openProperty, choose, closeProperty } from "../helpers/property.js";

//script and condition settings of the property panel (old Cypress E2E: prop-display, prop-input, prop-reflect).
//script candidates come from the files under the component (getFileList)
const handlers = {
  getFileList: ()=>{
    return [{ name: "run.sh", type: "file" }, { name: "check.sh", type: "file" }];
  }
};
const remoteHost = [{ name: "testHost", queue: [] }];

/**
 * open the property panel and, if given, an expansion panel
 * @param {object} component - component to select
 * @param {string|null} panel - data-cy of the expansion panel title
 * @returns {Promise<object>} wrapper and emit spy
 */
async function open(component, panel) {
  const opened = await openProperty(component, { handlers, state: { remoteHost } });
  if (panel) {
    await opened.wrapper.find(sel(panel)).trigger("click");
    await flushPromises();
  }
  return opened;
}

//comboboxes to choose a script file from
const scriptSelects = [
  { type: "task", panel: null, field: "script-autocomplete", prop: "script" },
  { type: "stepjobTask", panel: null, field: "script-autocomplete", prop: "script" },
  { type: "bulkjobTask", panel: null, field: "script-autocomplete", prop: "script" },
  { type: "task", panel: "component_property-advanced-panel_title", field: "checker-autocomplete", prop: "checker" },
  { type: "task", panel: "component_property-advanced-panel_title", field: "task_use_javascript-autocomplete", prop: "retryCondition" },
  { type: "if", panel: "component_property-condition-setting_title", field: "condition_use_javascript-autocomplete", prop: "condition" },
  { type: "while", panel: "component_property-condition-setting_title", field: "condition_use_javascript-autocomplete", prop: "condition" },
  { type: "bulkjobTask", panel: "component_property-bulijob_task-panel_title", field: "balkjob_use_javascript-autocomplete", prop: "condition", initial: { manualFinishCondition: true } }
];

describe.each(scriptSelects)("property panel $field ($type)", ({ type, panel, field, prop, initial = {} })=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
  });
  it("offers the files of the component and sends the chosen one with updateComponent", async ()=>{
    const component = makeComponent(type, initial);
    let emit;
    ({ wrapper, emit } = await open(component, panel));
    await choose(wrapper, `component_property-${field}`, "check.sh");
    expect(wrapper.find(`${sel(`component_property-${field}`)} input`).element.value).toBe("check.sh");
    await closeProperty(wrapper);
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ [prop]: "check.sh" }), "wf0", SIO.generalCallback);
  });
});

//switches that replace the script combobox with a javascript expression textarea
const javascriptConditions = [
  { type: "task", panel: "component_property-advanced-panel_title", prefix: "task_use_javascript", prop: "retryCondition" },
  { type: "if", panel: "component_property-condition-setting_title", prefix: "condition_use_javascript", prop: "condition" },
  { type: "while", panel: "component_property-condition-setting_title", prefix: "condition_use_javascript", prop: "condition" },
  { type: "bulkjobTask", panel: "component_property-bulijob_task-panel_title", prefix: "balkjob_use_javascript", prop: "condition", initial: { manualFinishCondition: true } }
];

describe.each(javascriptConditions)("property panel javascript condition ($type)", ({ type, panel, prefix, prop, initial = {} })=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the script select first, and a textarea instead when the switch is turned on", async ()=>{
    ({ wrapper } = await open(makeComponent(type, initial), panel));
    expect(wrapper.find(sel(`component_property-${prefix}-autocomplete`)).exists()).toBe(true);
    expect(wrapper.find(sel(`component_property-${prefix}-textarea`)).exists()).toBe(false);
    await wrapper.find(`${sel(`component_property-${prefix}-switch`)} input`).setValue(true);
    await flushPromises();
    expect(wrapper.find(sel(`component_property-${prefix}-autocomplete`)).exists()).toBe(false);
    expect(wrapper.find(sel(`component_property-${prefix}-textarea`)).exists()).toBe(true);
  });
  it("sends the javascript expression with updateComponent when the panel is closed", async ()=>{
    const component = makeComponent(type, initial);
    let emit;
    ({ wrapper, emit } = await open(component, panel));
    await wrapper.find(`${sel(`component_property-${prefix}-switch`)} input`).setValue(true);
    await flushPromises();
    await wrapper.find(`${sel(`component_property-${prefix}-textarea`)} textarea`).setValue("testJavaScript");
    await closeProperty(wrapper);
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ [prop]: "testJavaScript" }), "wf0", SIO.generalCallback);
  });
});

describe("property panel checker script", ()=>{
  it.each(["task"])("is shown for %s", async (type)=>{
    const { wrapper } = await open(makeComponent(type), "component_property-advanced-panel_title");
    expect(wrapper.find(sel("component_property-checker-autocomplete")).exists()).toBe(true);
    wrapper.unmount();
  });
  it.each(["stepjobTask", "bulkjobTask"])("is not shown for %s", async (type)=>{
    const { wrapper } = await open(makeComponent(type), null);
    expect(wrapper.find(sel("component_property-checker-autocomplete")).exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("property panel source script (task)", ()=>{
  it("is shown while use job scheduler is on, and the entered value is sent with updateComponent", async ()=>{
    const component = makeComponent("task", { host: "testHost", useJobScheduler: true });
    const { wrapper, emit } = await open(component, null);
    await wrapper.find(`${sel("component_property-source_script-text_field")} input`).setValue("env.sh");
    await closeProperty(wrapper);
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ sourceScript: "env.sh" }), "wf0", SIO.generalCallback);
    wrapper.unmount();
  });
});
