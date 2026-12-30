import { describe, it, expect, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { sel } from "../helpers/mount.js";
import { openProperty, choose, closeProperty } from "../helpers/property.js";

//remaining type-specific items of the property panel (old Cypress E2E: prop-display, prop-input, prop-reflect, cy-component)
const remoteHost = [{ name: "testHost", queue: [], jobScheduler: "PBSPro" }];
const jobScheduler = { PBSPro: { submit: "qsub" } };
const handlers = {
  getFileList: ()=>{
    return [{ name: "params.json", type: "file" }];
  }
};

/**
 * open the property panel and, if given, an expansion panel
 * @param {object} component - component to select
 * @param {string|null} panel - data-cy of the expansion panel title
 * @returns {Promise<object>} wrapper and emit spy
 */
async function open(component, panel = null) {
  const opened = await openProperty(component, { handlers, state: { remoteHost, jobScheduler } });
  if (panel) {
    await opened.wrapper.find(sel(panel)).trigger("click");
    await flushPromises();
  }
  return opened;
}

/**
 * add an item to a list form by typing it and pressing enter
 * @param {object} wrapper - wrapper of the application
 * @param {string} dataCy - data-cy of the list form
 * @param {string} name - item to add
 */
async function addListItem(wrapper, dataCy, name) {
  const input = wrapper.find(`${sel(dataCy)} ${sel("list_form-add-text_field")} input`);
  await input.setValue(name);
  await input.trigger("change");
  await input.trigger("keyup", { key: "Enter" });
  await flushPromises();
}

/**
 * assert that updateComponent was sent with the given properties
 * @param {object} emit - emit spy
 * @param {object} component - component
 * @param {object} props - expected properties
 */
function expectUpdated(emit, component, props) {
  expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining(props), "wf0", SIO.generalCallback);
}

//task needs a remote host for the remote file setting, stepjobTask and bulkjobTask always have it enabled
const remoteTypes = [
  { type: "task", initial: { host: "testHost" } },
  { type: "stepjobTask", initial: {} },
  { type: "bulkjobTask", initial: { host: "testHost" } }
];
describe.each(remoteTypes)("property panel remote file setting ($type)", ({ type, initial })=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
  });
  it.each(["include", "exclude"])("lists an added %s pattern and sends it with updateComponent", async (list)=>{
    const component = makeComponent(type, initial);
    let emit;
    ({ wrapper, emit } = await open(component, "component_property-remote_file-panel_title"));
    await addListItem(wrapper, `component_property-${list}-list_form`, "*.dat");
    expect(wrapper.find(sel(`component_property-${list}-list_form`)).text()).toContain("*.dat");
    await closeProperty(wrapper);
    expectUpdated(emit, component, { [list]: ["*.dat"] });
  });
  it.each([
    ["remove", 0, 2],
    ["keep", 1, 2],
    ["same", 2, 0]
  ])("sends clean up flag %s (%i) with updateComponent", async (radio, value, before)=>{
    const component = makeComponent(type, { ...initial, cleanupFlag: before });
    let emit;
    ({ wrapper, emit } = await open(component, "component_property-remote_file-panel_title"));
    expect(wrapper.findAll("[data-cy$='-radio'] input[type='radio']")).toHaveLength(3);
    await wrapper.find(`${sel(`component_property-${radio}-radio`)} input`).setValue(true);
    await flushPromises();
    await closeProperty(wrapper);
    expectUpdated(emit, component, { cleanupFlag: value });
  });
});

describe("property panel remote file setting (task on localhost)", ()=>{
  it("is disabled", async ()=>{
    const { wrapper } = await open(makeComponent("task", { host: "localhost" }), null);
    expect(wrapper.find(sel("component_property-remote_file-panel_title")).element.closest(".v-expansion-panel").classList).toContain("v-expansion-panel--disabled");
    wrapper.unmount();
  });
});

describe.each(["task", "stepjob", "bulkjobTask"])("property panel submit command (%s)", (type)=>{
  it("shows the submit command of the job scheduler of the host while use job scheduler is on", async ()=>{
    const { wrapper } = await open(makeComponent(type, { host: "testHost", useJobScheduler: true }));
    expect(wrapper.find(`${sel("component_property-submit_command-text_field")} input`).element.value).toBe("qsub");
    wrapper.unmount();
  });
});
describe("property panel submit command (task)", ()=>{
  it("is not shown while use job scheduler is off", async ()=>{
    const { wrapper } = await open(makeComponent("task", { host: "testHost", useJobScheduler: false }));
    expect(wrapper.find(sel("component_property-submit_command-text_field")).exists()).toBe(false);
    expect(wrapper.find(sel("component_property-submit_option-text_field")).exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("property panel index list (foreach)", ()=>{
  it("lists an added index and sends the list with updateComponent", async ()=>{
    const component = makeComponent("foreach");
    const { wrapper, emit } = await open(component, "component_property-loop_set_foreach-panel_title");
    await addListItem(wrapper, "component_property-index_foreach-list_form", "foo");
    await addListItem(wrapper, "component_property-index_foreach-list_form", "bar");
    expect(wrapper.find(sel("component_property-index_foreach-list_form")).text()).toContain("bar");
    await closeProperty(wrapper);
    expectUpdated(emit, component, { indexList: ["foo", "bar"] });
    wrapper.unmount();
  });
});

describe("property panel parameter file (bulkjobTask)", ()=>{
  it("offers the files of the component and sends the chosen one with updateComponent", async ()=>{
    const component = makeComponent("bulkjobTask", { usePSSettingFile: true });
    const { wrapper, emit } = await open(component, "component_property-bulijob_task-panel_title");
    await choose(wrapper, "component_property-parameter_file_bulkjob-autocomplete", "params.json");
    expect(wrapper.find(`${sel("component_property-parameter_file_bulkjob-autocomplete")} input`).element.value).toBe("params.json");
    await closeProperty(wrapper);
    expectUpdated(emit, component, { parameterFile: "params.json" });
    wrapper.unmount();
  });
});

describe("property panel upload setting (source)", ()=>{
  it("shows the upload on demand switch and the source file name, which is hidden while the switch is on", async ()=>{
    const { wrapper } = await open(makeComponent("source"), "component_property-upload_setting-panel_title");
    expect(wrapper.find(sel("component_property-upload_on_demand-switch")).exists()).toBe(true);
    expect(wrapper.find(sel("component_property-source_file_name-text_field")).exists()).toBe(true);
    await wrapper.find(`${sel("component_property-upload_on_demand-switch")} input`).setValue(true);
    await flushPromises();
    expect(wrapper.find(sel("component_property-source_file_name-text_field")).exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("property panel input/output labels (task)", ()=>{
  it("shows the labels of input files and output files", async ()=>{
    const { wrapper } = await open(makeComponent("task"), "component_property-in_out_files-panel_title");
    expect(wrapper.find(sel("component_property-input_files-label")).text()).toBe("input files");
    expect(wrapper.find(sel("component_property-output_files-label")).text()).toBe("output files");
    wrapper.unmount();
  });
});

describe("property panel source script (task)", ()=>{
  it("disappears when use job scheduler is switched off, and comes back when it is switched on", async ()=>{
    const { wrapper } = await open(makeComponent("task", { host: "testHost", useJobScheduler: true }));
    const schedulerSwitch = wrapper.find(`${sel("component_property-job_scheduler-switch")} input`);
    expect(wrapper.find(sel("component_property-source_script-text_field")).exists()).toBe(true);
    await schedulerSwitch.setValue(false);
    await flushPromises();
    expect(wrapper.find(sel("component_property-source_script-text_field")).exists()).toBe(false);
    await schedulerSwitch.setValue(true);
    await flushPromises();
    expect(wrapper.find(sel("component_property-source_script-text_field")).exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("property panel step number (stepjobTask)", ()=>{
  it("shows the step number that the server calculated, and it can not be edited", async ()=>{
    const { wrapper } = await open(makeComponent("stepjobTask", { stepnum: 1, useDependency: true }), "component_property-stepjob_task-panel_title");
    const input = wrapper.find(`${sel("component_property-step_number-text_field")} input`);
    expect(input.element.value).toBe("1");
    expect(input.attributes("readonly")).toBeDefined();
    wrapper.unmount();
  });
});
