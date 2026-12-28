import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushPromises, DOMWrapper } from "@vue/test-utils";
import { sel } from "../helpers/mount.js";
import { mountWorkflowPage } from "../helpers/workflowPage.js";

//the workflow screen as a whole (old Cypress E2E: clean-project)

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

describe("workflow screen", ()=>{
  let wrapper;
  let store;
  let emit;
  let listeners;
  beforeEach(async ()=>{
    //projectOperation is not answered, so that the toast of its result does not hide what is checked
    ({ wrapper, store, emit, listeners } = await mountWorkflowPage());
  });
  afterEach(()=>{
    wrapper.unmount();
  });

  describe("clean project", ()=>{
    /**
     * click clean project and OK in the confirmation
     */
    async function cleanProject() {
      listeners.projectState("finished");
      await flushPromises();
      await wrapper.find(sel("workflow-cleanup_project-btn")).trigger("click");
      await flushPromises();
      await inDocument(sel("versatile_dialog_cleanProject-ok-btn")).trigger("click");
      await flushPromises();
    }
    it("sends cleanProject and clears the shown toast message", async ()=>{
      await store.dispatch("showSnackbar", { message: "test toast message for clean", timeout: -1 });
      await flushPromises();
      expect(store.state.openSnackbar).toBe(true);
      await cleanProject();
      expect(emit).toHaveBeenCalledWith("projectOperation", "/proj", "cleanProject", expect.any(Function));
      expect(store.state.openSnackbar).toBe(false);
      expect(store.state.snackbarMessage).toBe("");
    });
    it("clears the toast messages waiting in the queue", async ()=>{
      await store.dispatch("showSnackbar", { message: "first toast message", timeout: -1 });
      store.state.snackbarQueue.push({ message: "queued toast message 1", timeout: -1 }, { message: "queued toast message 2", timeout: -1 });
      await cleanProject();
      expect(store.state.snackbarQueue.map((e)=>{
        return e.message;
      })).not.toContain("queued toast message 1");
      expect(store.state.snackbarQueue).toHaveLength(0);
      expect(store.state.openSnackbar).toBe(false);
    });
  });
});
