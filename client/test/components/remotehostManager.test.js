import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushPromises, DOMWrapper } from "@vue/test-utils";
import RemotehostManager from "@/components/remotehost/remotehostManager.vue";
import { mountInApp, sel, stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";
import { choose } from "../helpers/property.js";

//remote host settings screen (old Cypress E2E: remotehost). Saving on the server is checked by the server tests (T1);
//here, what the screen sends and shows. Choosing a key file with the file browser is in E2E (S3).

const existing = { id: "h1", name: "existingHost", host: "example.com", user: "alice", port: 22, path: "/home/alice", jobScheduler: "PBSPro", numJob: 5, renewInterval: 1, statusCheckInterval: 30, maxStatusCheckError: 3, execInterval: 2, readyTimeout: 4 };

/**
 * find an element in the whole document (including teleported dialogs)
 * @param {string} selector - CSS selector
 * @returns {DOMWrapper} wrapper of the element
 */
function inDocument(selector) {
  const element = document.querySelector(selector);
  expect(element, selector).not.toBeNull();
  return new DOMWrapper(element);
}

/**
 * type into a text field of the dialog
 * @param {string} field - data-cy without the add_new_host- prefix
 * @param {string} value - value to type
 */
async function typeInto(field, value) {
  const input = inDocument(`${sel(`add_new_host-${field}`)} input`);
  await input.setValue(value);
  await input.trigger("blur");
  await flushPromises();
}

//text fields of the dialog: field, property, typed value, value sent to the server
const textFields = [
  ["label-text_field", "name", "TestLabel", "TestLabel"],
  ["hostname-text_field", "host", "TestHostName", "TestHostName"],
  ["port_number_label-text_field", "port", "20", 20],
  ["user_id-text_field", "user", "TestUser", "TestUser"],
  ["work_dir_label-text_field", "path", "$TESTHOME", "$TESTHOME"],
  ["private_key_path-text_field", "keyFile", "TestPrivate.key", "TestPrivate.key"],
  ["max_number_of_jobs-text_field", "numJob", "100", 100],
  ["shared_path_on_shared_host-text_field", "sharedPath", "/shared", "/shared"],
  ["connection_renewal-text_field", "renewInterval", "5", 5],
  ["status_check-text_field", "statusCheckInterval", "200", 200],
  ["max_number-text_field", "maxStatusCheckError", "11", 11],
  ["execution_interval-text_field", "execInterval", "6", 6],
  ["timeout_during-text_field", "readyTimeout", "7", 7]
];

describe("remote host settings", ()=>{
  let wrapper;
  let emit;
  beforeEach(async ()=>{
    emit = stubEmitGlobal({
      getJobSchedulerLabelList: ()=>{
        return ["PBSPro", "SLURM"];
      },
      getHostList: ()=>{
        return [structuredClone(existing)];
      },
      removeHost: ()=>{
        return true;
      }
    });
    wrapper = await mountInApp(RemotehostManager, { store: resetStore({}) });
  });
  afterEach(()=>{
    wrapper.unmount();
  });

  /**
   * calls of an event sent to the server
   * @param {string} event - event name
   * @returns {Array[]} arguments of the calls
   */
  function sent(event) {
    return emit.mock.calls.filter((c)=>{
      return c[0] === event;
    });
  }

  /**
   * open the new host dialog and the advanced settings, and fill the required fields
   */
  async function openNewHostDialog() {
    await wrapper.find(sel("remotehost-new_remote_host_setting-btn")).trigger("click");
    await flushPromises();
    await inDocument(sel("add_new_host-advanced_settings-title")).trigger("click");
    await flushPromises();
    await typeInto("label-text_field", "required-label");
    await typeInto("hostname-text_field", "required-host");
    await typeInto("user_id-text_field", "required-user");
  }

  /**
   * click OK of the dialog and return the host sent with addHost
   * @returns {object} host
   */
  async function submit() {
    await inDocument(sel("add_new_host-ok-btn")).trigger("click");
    await flushPromises();
    const calls = sent("addHost");
    expect(calls).toHaveLength(1);
    return calls[0][1];
  }

  it("lists the remote hosts", ()=>{
    const table = wrapper.find(sel("remotehost-items-data_table"));
    expect(table.text()).toContain("existingHost");
    expect(table.text()).toContain("example.com");
  });
  it("opens the dialog with new remote host setting", async ()=>{
    await wrapper.find(sel("remotehost-new_remote_host_setting-btn")).trigger("click");
    await flushPromises();
    expect(inDocument(sel("add_new_host-add_new_host-card_title")).exists()).toBe(true);
  });
  it.each(textFields)("shows the value typed into %s and sends it as %s", async (field, prop, input, expected)=>{
    await openNewHostDialog();
    await typeInto(field, input);
    expect(inDocument(`${sel(`add_new_host-${field}`)} input`).element.value).toBe(input);
    expect((await submit())[prop]).toBe(expected);
  });
  it.each([
    ["use_bulkjob-checkbox", "useBulkjob"],
    ["use_stepjob-checkbox", "useStepjob"]
  ])("sends %s checked", async (field, prop)=>{
    await openNewHostDialog();
    const box = inDocument(`${sel(`add_new_host-${field}`)} input`);
    await box.trigger("click");
    await flushPromises();
    expect(box.element.checked).toBe(true);
    expect((await submit())[prop]).toBe(true);
  });
  it("sends the chosen job scheduler", async ()=>{
    await openNewHostDialog();
    await choose(wrapper, "add_new_host-job_schedulers-select", "SLURM");
    expect((await submit()).jobScheduler).toBe("SLURM");
  });
  it("sends the chosen shared host", async ()=>{
    await openNewHostDialog();
    await choose(wrapper, "add_new_host-shared_host-select", "existingHost");
    expect((await submit()).sharedHost).toBe("existingHost");
  });
  it("sends the entered available queues", async ()=>{
    await openNewHostDialog();
    const input = inDocument(`${sel("add_new_host-available_queues-combobox")} input`);
    await input.setValue("TestQueues");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect((await submit()).queue).toEqual(["TestQueues"]);
  });
  it("cannot be saved with a label that is already used", async ()=>{
    await wrapper.find(sel("remotehost-new_remote_host_setting-btn")).trigger("click");
    await flushPromises();
    await typeInto("label-text_field", "existingHost");
    await typeInto("hostname-text_field", "h");
    await typeInto("user_id-text_field", "u");
    expect(inDocument(sel("add_new_host-ok-btn")).attributes("disabled")).toBeDefined();
  });
  it("shows the added host in the list with what the server stored", async ()=>{
    emit.mockImplementation((event, host, cb)=>{
      if (event === "addHost") {
        cb("h2", { ...host, name: "storedLabel" });
      }
    });
    await openNewHostDialog();
    await submit();
    expect(wrapper.find(sel("remotehost-items-data_table")).text()).toContain("storedLabel");
  });
  it("shows the stored values in the edit dialog and sends updateHost", async ()=>{
    await wrapper.find(`${sel("remotehost-items-data_table")} ${sel("action_row-edit-btn")}`).trigger("click");
    await flushPromises();
    await inDocument(sel("add_new_host-advanced_settings-title")).trigger("click");
    await flushPromises();
    const values = {
      "label-text_field": "existingHost",
      "hostname-text_field": "example.com",
      "port_number_label-text_field": "22",
      "user_id-text_field": "alice",
      "work_dir_label-text_field": "/home/alice",
      "max_number_of_jobs-text_field": "5",
      "connection_renewal-text_field": "1",
      "status_check-text_field": "30",
      "max_number-text_field": "3",
      "execution_interval-text_field": "2",
      "timeout_during-text_field": "4"
    };
    for (const [field, value] of Object.entries(values)) {
      expect(inDocument(`${sel(`add_new_host-${field}`)} input`).element.value, field).toBe(value);
    }
    await typeInto("hostname-text_field", "changed.example.com");
    await inDocument(sel("add_new_host-ok-btn")).trigger("click");
    await flushPromises();
    expect(sent("updateHost")[0][1]).toMatchObject({ id: "h1", host: "changed.example.com" });
  });
  it.each([
    ["cancel", false],
    ["remove", true]
  ])("removes the host only when %s is chosen in the confirmation", async (button, removed)=>{
    await wrapper.find(`${sel("remotehost-items-data_table")} ${sel("action_row-delete-btn")}`).trigger("click");
    await flushPromises();
    await inDocument(sel(`buttons-${button}-btn`)).trigger("click");
    await flushPromises();
    expect(sent("removeHost")).toHaveLength(removed ? 1 : 0);
    expect(wrapper.find(sel("remotehost-items-data_table")).text()
      .includes("existingHost")).toBe(!removed);
  });
});

//settings that are only in some hosts: all of them must come back when the dialog is opened again
describe("remote host settings of a host with a job scheduler", ()=>{
  const full = { ...existing, id: "h2", name: "fullHost", port: 2222, keyFile: "/home/alice/.ssh/id_test", queue: ["small", "large"], useBulkjob: true, useStepjob: true, sharedHost: "existingHost", sharedPath: "/shared" };
  let wrapper;
  beforeEach(async ()=>{
    stubEmitGlobal({
      getJobSchedulerLabelList: ()=>{
        return ["PBSPro", "SLURM"];
      },
      getHostList: ()=>{
        return [structuredClone(existing), structuredClone(full)];
      }
    });
    wrapper = await mountInApp(RemotehostManager, { store: resetStore({}) });
  });
  afterEach(()=>{
    wrapper.unmount();
  });

  /**
   * row of the host in the list
   * @returns {object} wrapper of the row
   */
  function row() {
    return wrapper.findAll(`${sel("remotehost-items-data_table")} tbody tr`).find((e)=>{
      return e.text().includes("fullHost");
    });
  }
  it("lists host name, user, port and private key", ()=>{
    const cells = row().findAll("td")
      .map((e)=>{
        return e.text();
      });
    expect(cells).toEqual(expect.arrayContaining(["fullHost", "example.com", "alice", "2222", "/home/alice/.ssh/id_test"]));
  });
  it("shows the stored key, scheduler, queues, bulk and step job and shared path in the edit dialog", async ()=>{
    await row().find(sel("action_row-edit-btn"))
      .trigger("click");
    await flushPromises();
    expect(inDocument(`${sel("add_new_host-private_key_path-text_field")} input`).element.value).toBe("/home/alice/.ssh/id_test");
    expect(inDocument(`${sel("add_new_host-shared_path_on_shared_host-text_field")} input`).element.value).toBe("/shared");
    expect(inDocument(sel("add_new_host-job_schedulers-select")).text()).toContain("PBSPro");
    expect(inDocument(sel("add_new_host-shared_host-select")).text()).toContain("existingHost");
    expect(inDocument(sel("add_new_host-available_queues-combobox")).text()).toContain("small");
    expect(inDocument(sel("add_new_host-available_queues-combobox")).text()).toContain("large");
    expect(inDocument(`${sel("add_new_host-use_bulkjob-checkbox")} input`).element.checked).toBe(true);
    expect(inDocument(`${sel("add_new_host-use_stepjob-checkbox")} input`).element.checked).toBe(true);
  });
});
