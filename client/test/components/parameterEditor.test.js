import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushPromises, DOMWrapper } from "@vue/test-utils";
import ParameterEditor from "@/components/rapid/parameterEditor.vue";
import { makeComponent } from "../helpers/components.js";
import { mountInApp, sel, stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";
import { choose } from "../helpers/property.js";

//parameter setting editor of parameterStudy: targetFiles, parameters, scatter and gather (old Cypress E2E: ps-setting).
//dialogs are teleported to body, so their contents are looked up in document.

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
 * type a value into a text field, a combobox or a list form add field, and commit it
 * @param {string} selector - selector of the field
 * @param {string} value - value
 */
async function typeInto(selector, value) {
  const input = inDocument(`${selector} input`);
  await input.setValue(value);
  await input.trigger("change");
  await input.trigger("blur");
  await flushPromises();
}

describe("parameter setting editor", ()=>{
  let wrapper;
  let emit;
  let editor;
  beforeEach(async ()=>{
    const ps = makeComponent("parameterStudy", { name: "PS0" });
    emit = stubEmitGlobal({
      getFileList: ()=>{
        return [{ name: "run.sh", type: "file" }];
      },
      getComponentTree: ()=>{
        return ps;
      },
      saveFile: ()=>{
        return true;
      }
    });
    const store = resetStore({
      projectRootDir: "/proj",
      rootComponentID: "wf0",
      currentComponent: { ID: "wf0", type: "workflow", descendants: [ps] },
      componentPath: { wf0: "./", [ps.ID]: "./PS0" },
      selectedComponent: ps,
      selectedText: "value"
    });
    wrapper = await mountInApp(ParameterEditor, { store, props: { readOnly: false } });
    editor = wrapper.findComponent(ParameterEditor);
  });
  afterEach(()=>{
    wrapper.unmount();
  });

  /**
   * save the setting and return what is sent to the server
   * @returns {object} parameter setting sent with saveFile
   */
  function saved() {
    editor.vm.save();
    const call = emit.mock.calls.findLast((e)=>{
      return e[0] === "saveFile";
    });
    expect(call, "saveFile").toBeDefined();
    return JSON.parse(call[4]);
  }

  describe("targetFiles", ()=>{
    it("shows the filename field when add new target file is clicked", async ()=>{
      await wrapper.find(sel("target_files-add_target_file-btn")).trigger("click");
      await flushPromises();
      expect(inDocument(`${sel("target_files-target_file_name-text_field")} input`).exists()).toBe(true);
    });
    it("shows the entered filename in the field", async ()=>{
      await wrapper.find(sel("target_files-add_target_file-btn")).trigger("click");
      await flushPromises();
      await typeInto(sel("target_files-target_file_name-text_field"), "run.sh");
      expect(inDocument(`${sel("target_files-target_file_name-text_field")} input`).element.value).toBe("run.sh");
    });
    it("lists an added target file, opens it in a new tab and saves it", async ()=>{
      await wrapper.find(sel("target_files-add_target_file-btn")).trigger("click");
      await flushPromises();
      await typeInto(sel("target_files-target_file_name-text_field"), "run.sh");
      await inDocument(sel("target_files-ok-btn")).trigger("click");
      await flushPromises();
      expect(wrapper.find(sel("target_files-data-data_table")).text()).toContain("run.sh");
      expect(editor.emitted("openNewTab")[0]).toEqual(["run.sh", "/proj/./PS0"]);
      expect(saved().targetFiles).toEqual([{ targetName: "run.sh" }]);
    });
    it("removes a target file with the delete button", async ()=>{
      await wrapper.find(sel("target_files-add_target_file-btn")).trigger("click");
      await flushPromises();
      await typeInto(sel("target_files-target_file_name-text_field"), "run.sh");
      await inDocument(sel("target_files-ok-btn")).trigger("click");
      await flushPromises();
      await wrapper.find(`${sel("target_files-data-data_table")} ${sel("action_row-delete-btn")}`).trigger("click");
      await flushPromises();
      expect(wrapper.find(sel("target_files-data-data_table")).text()).not.toContain("run.sh");
    });
  });

  describe("parameters", ()=>{
    it("shows the currently selected text of the editor", ()=>{
      expect(wrapper.find(`${sel("parameter-selected_text-text_field")} input`).element.value).toBe("value");
    });
    it("shows the min, max and step fields when add new parameter is clicked", async ()=>{
      await wrapper.find(sel("parameter-add_new_parameter_btn")).trigger("click");
      await flushPromises();

      for (const field of ["min", "max", "step"]) {
        expect(inDocument(`${sel(`parameter-${field}-text_field`)} input`).exists()).toBe(true);
      }
    });
    it("adds a min-max-step parameter for the selected text, asks to insert braces and saves it", async ()=>{
      await wrapper.find(sel("parameter-add_new_parameter_btn")).trigger("click");
      await flushPromises();
      await typeInto(sel("parameter-min-text_field"), "1");
      await typeInto(sel("parameter-max-text_field"), "3");
      await typeInto(sel("parameter-step-text_field"), "2");
      expect(inDocument(`${sel("parameter-max-text_field")} input`).element.value).toBe("3");
      await inDocument(sel("parameter-ok-btn")).trigger("click");
      await flushPromises();
      expect(editor.emitted("insertBraces")).toHaveLength(1);
      expect(saved().params).toEqual([{ keyword: "value", type: "min-max-step", min: 1, max: 3, step: 2 }]);
    });
    it.each([
      ["list", "10"],
      ["files", "input.dat"]
    ])("adds a %s parameter with the entered value and saves it", async (type, value)=>{
      await wrapper.find(sel("parameter-add_new_parameter_btn")).trigger("click");
      await flushPromises();
      await choose(wrapper, "parameter-parameter_setting-select", type);
      const form = `${sel(`parameter-${type}-list_form`)} ${sel("list_form-add-text_field")}`;
      await typeInto(form, value);
      await inDocument(`${form} input`).trigger("keyup", { key: "Enter" });
      await flushPromises();
      expect(inDocument(sel(`parameter-${type}-list_form`)).text()).toContain(value);
      await inDocument(sel("parameter-ok-btn")).trigger("click");
      await flushPromises();
      expect(saved().params).toEqual([expect.objectContaining({ keyword: "value", type, [type]: [value] })]);
    });
  });

  describe.each([
    ["scatter", "parameter_editor-scatter-gather_scatter"],
    ["gather", "parameter_editor-gather-gather_scatter"]
  ])("%s", (label, dataCy)=>{
    it("shows the srcName and dstName fields when add new setting is clicked", async ()=>{
      await wrapper.find(`${sel(dataCy)} ${sel("gather_scatter-add_new_setting_btn")}`).trigger("click");
      await flushPromises();
      expect(inDocument(`${sel("gather_scatter-srcName_text_field")} input`).exists()).toBe(true);
      expect(inDocument(`${sel("gather_scatter-dstName_text_field")} input`).exists()).toBe(true);
    });
    it("lists an added setting with the entered names and saves it", async ()=>{
      await wrapper.find(`${sel(dataCy)} ${sel("gather_scatter-add_new_setting_btn")}`).trigger("click");
      await flushPromises();
      await typeInto(sel("gather_scatter-srcName_text_field"), "src.dat");
      await typeInto(sel("gather_scatter-dstName_text_field"), "dst.dat");
      expect(inDocument(`${sel("gather_scatter-srcName_text_field")} input`).element.value).toBe("src.dat");
      expect(inDocument(`${sel("gather_scatter-dstName_text_field")} input`).element.value).toBe("dst.dat");
      await inDocument(sel("gather_scatter-ok-btn")).trigger("click");
      await flushPromises();
      expect(wrapper.find(sel(dataCy)).text()).toContain("src.dat");
      expect(saved()[label]).toEqual([expect.objectContaining({ srcName: "src.dat", dstName: "dst.dat" })]);
    });
  });
});
