import { describe, it, expect, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { sel } from "../helpers/mount.js";
import { openProperty, choose, closeProperty as close } from "../helpers/property.js";

//host and queue selection of the property panel (old Cypress E2E: close-select-host)
const remoteHost = [{ name: "testHost", queue: ["testQueue1", "testQueue2"] }];
const hostTypes = ["task", "stepjob", "bulkjobTask", "storage", "hpciss", "hpcisstar"];
const jobSchedulerTypes = ["task", "stepjob", "bulkjobTask"];

describe.each(hostTypes)("property panel host (%s)", (type)=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the host select with the host of the component", async ()=>{
    const component = makeComponent(type);
    ({ wrapper } = await openProperty(component, { state: { remoteHost } }));
    const select = wrapper.find(sel("component_property-host-select"));
    expect(select.exists()).toBe(true);
    //hpciss and hpcisstar have no host until one is chosen, the others start with localhost
    expect(select.find(".v-select__selection").exists() ? select.find(".v-select__selection").text() : null).toBe(component.host);
  });
  it("shows the chosen remote host and sends it with updateComponent when the panel is closed", async ()=>{
    const component = makeComponent(type);
    let emit;
    ({ wrapper, emit } = await openProperty(component, { state: { remoteHost } }));
    await choose(wrapper, "component_property-host-select", "testHost");
    expect(wrapper.find(sel("component_property-host-select")).text()).toContain("testHost");
    await close(wrapper);
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ host: "testHost" }), "wf0", SIO.generalCallback);
  });
});

describe.each(jobSchedulerTypes)("property panel queue (%s)", (type)=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the queue select only while use job scheduler is on", async ()=>{
    ({ wrapper } = await openProperty(makeComponent(type, { host: "testHost", useJobScheduler: false }), { state: { remoteHost } }));
    expect(wrapper.find(sel("component_property-queue-select")).exists()).toBe(false);
    wrapper.unmount();
    ({ wrapper } = await openProperty(makeComponent(type, { host: "testHost", useJobScheduler: true }), { state: { remoteHost } }));
    expect(wrapper.find(sel("component_property-queue-select")).exists()).toBe(true);
  });
  it("shows the chosen queue and sends it with updateComponent when the panel is closed", async ()=>{
    const component = makeComponent(type, { host: "testHost", useJobScheduler: true });
    let emit;
    ({ wrapper, emit } = await openProperty(component, { state: { remoteHost } }));
    await choose(wrapper, "component_property-queue-select", "testQueue2");
    expect(wrapper.find(sel("component_property-queue-select")).text()).toContain("testQueue2");
    await close(wrapper);
    expect(emit).toHaveBeenCalledWith("updateComponent", "/proj", component.ID, expect.objectContaining({ queue: "testQueue2" }), "wf0", SIO.generalCallback);
  });
});

describe("property panel use job scheduler switch (task)", ()=>{
  it("turns the queue select on when the switch is clicked", async ()=>{
    const { wrapper } = await openProperty(makeComponent("task", { host: "testHost", useJobScheduler: false }), { state: { remoteHost } });
    await wrapper.find(`${sel("component_property-job_scheduler-switch")} input`).setValue(true);
    await flushPromises();
    expect(wrapper.find(sel("component_property-queue-select")).exists()).toBe(true);
    wrapper.unmount();
  });
});
