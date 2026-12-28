import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushPromises } from "@vue/test-utils";
import GraphView from "@/components/graphView.vue";
import { makeComponent } from "../helpers/components.js";
import { mountInApp, stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";

//copy, cut and paste of components with Ctrl+C/X/V on the workflow graph (old Cypress E2E: shortcut)

/**
 * press a key with Ctrl on the given element
 * @param {EventTarget} target - element that has the focus
 * @param {string} key - key
 */
function pressCtrl(target, key) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true }));
}

describe("shortcut keys on the workflow graph", ()=>{
  let wrapper;
  let emit;
  let store;
  let task;
  beforeEach(async ()=>{
    task = makeComponent("task", { name: "task0" });
    emit = stubEmitGlobal();
    store = resetStore({
      projectRootDir: "/proj",
      rootComponentID: "wf0",
      currentComponent: { ID: "wf0", type: "workflow", inputFiles: [], outputFiles: [], descendants: [task] },
      componentPath: { wf0: "./", [task.ID]: "./task0" }
    });
    wrapper = await mountInApp(GraphView, { store });
    await store.dispatch("selectedComponent", task);
    await flushPromises();
  });
  afterEach(()=>{
    wrapper.unmount();
  });
  it("copies the selected component with Ctrl+C and pastes it with Ctrl+V", async ()=>{
    pressCtrl(document.body, "c");
    expect(store.state.copyInfo).toEqual({ type: "copy", ID: task.ID });
    pressCtrl(document.body, "v");
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("pasteComponent", "/proj", { type: "copy", ID: task.ID }, "wf0", expect.anything(), expect.any(Function));
    expect(store.state.copyInfo).toBeNull();
  });
  it("cuts the selected component with Ctrl+X", ()=>{
    pressCtrl(document.body, "x");
    expect(store.state.copyInfo).toEqual({ type: "cut", ID: task.ID, parentID: "wf0" });
  });
  it("does not paste a cut component into the same parent", async ()=>{
    pressCtrl(document.body, "x");
    pressCtrl(document.body, "v");
    await flushPromises();
    expect(emit.mock.calls.map((c)=>{
      return c[0];
    })).not.toContain("pasteComponent");
  });
  it.each(["input", "textarea"])("does not take Ctrl+C/X/V while a %s is being edited", async (tag)=>{
    const field = document.createElement(tag);
    document.body.appendChild(field);
    field.focus();

    for (const key of ["c", "x", "v"]) {
      pressCtrl(field, key);
    }
    await flushPromises();
    expect(store.state.copyInfo).toBeNull();
    expect(emit.mock.calls.map((c)=>{
      return c[0];
    })).not.toContain("pasteComponent");
    field.remove();
  });
});
