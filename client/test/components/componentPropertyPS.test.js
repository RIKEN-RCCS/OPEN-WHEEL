import { describe, it, expect, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { sel } from "../helpers/mount.js";
import { openProperty, choose, closeProperty } from "../helpers/property.js";

//PS setting panel of the property panel (old Cypress E2E: ps-setting)
const handlers = {
  getFileList: ()=>{
    return [{ name: "parameterSetting.json", type: "file" }, { name: "params2.json", type: "file" }];
  }
};

describe("property panel PS setting (parameterStudy)", ()=>{
  let wrapper;
  let emit;
  let component;
  afterEach(()=>{
    wrapper.unmount();
  });

  /**
   * open the property panel of a parameterStudy component and its PS setting panel
   */
  async function open() {
    component = makeComponent("parameterStudy");
    ({ wrapper, emit } = await openProperty(component, { handlers }));
    await wrapper.find(sel("component_property-ps-panel_title")).trigger("click");
    await flushPromises();
  }
  it("shows the parameter file of the component", async ()=>{
    await open();
    expect(wrapper.find(`${sel("component_property-parameter_file-autocomplete")} input`).element.value).toBe("parameterSetting.json");
  });
  it("sends the chosen parameter file with updateComponent when the panel is closed", async ()=>{
    await open();
    await choose(wrapper, "component_property-parameter_file-autocomplete", "params2.json");
    expect(wrapper.find(`${sel("component_property-parameter_file-autocomplete")} input`).element.value).toBe("params2.json");
    await closeProperty(wrapper);
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ parameterFile: "params2.json" }), "wf0", SIO.generalCallback);
  });
  it.each([
    ["force_overwrite-switch", "forceOverwrite"],
    ["delete_all_instances-switch", "deleteLoopInstance"]
  ])("shows the %s off, and sends it turned on with updateComponent", async (field, prop)=>{
    await open();
    const input = wrapper.find(`${sel(`component_property-${field}`)} input`);
    expect(input.element.checked).toBe(false);
    await input.setValue(true);
    await flushPromises();
    expect(input.element.checked).toBe(true);
    await closeProperty(wrapper);
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ [prop]: true }), "wf0", SIO.generalCallback);
  });
});
