import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { flushPromises, DOMWrapper } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import FileBrowser from "@/components/fileBrowser.vue";
import { makeComponent } from "../helpers/components.js";
import { mountInApp, sel, stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";

//file area of the property panel (old Cypress E2E: file-area, display part). Creating the files on the server
//is checked by the server tests (T1); here, what the screen sends and shows.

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

//storage uses its storage path, source lists its files in another mode, the others their component directory
const cases = [
  { type: "task", dir: "/proj/comp0", mode: "underComponent" },
  { type: "source", dir: "/proj/comp0", mode: "sourceComponent" },
  { type: "storage", dir: "/storage", mode: "underComponent", values: { storagePath: "/storage" } }
];

describe.each(cases)("file area ($type)", ({ type, dir, mode, values = {} })=>{
  let wrapper;
  let emit;
  let files;
  beforeEach(async ()=>{
    for (const name of ["listenOnDrop", "onUploaderEvent", "removeUploaderEvent", "onGlobal", "off"]) {
      vi.spyOn(SIO, name).mockImplementation(()=>{});
    }
    files = [{ path: dir, name: "existing.txt", type: "file", islink: false }];
    emit = stubEmitGlobal({
      getFileList: (root, { path })=>{
        //the new directory is empty
        return path === dir ? structuredClone(files) : [];
      },
      createNewFile: ()=>{
        return true;
      },
      createNewDir: ()=>{
        return true;
      }
    });
    const component = makeComponent(type, { name: "comp0", ...values });
    const store = resetStore({
      projectRootDir: "/proj",
      componentPath: { wf0: "./", [component.ID]: "./comp0" },
      selectedComponent: component,
      copySelectedComponent: structuredClone(component)
    });
    wrapper = await mountInApp(FileBrowser, { store, props: { readonly: false } });
  });
  afterEach(()=>{
    wrapper.unmount();
  });

  /**
   * names shown in the tree
   * @returns {string} text of the tree
   */
  function tree() {
    return wrapper.find(sel("file_browser-treeview-treeview")).text();
  }

  /**
   * create a file or a directory with the buttons and the dialog
   * @param {string} button - new_file or new_dir
   * @param {string} name - name to enter
   */
  async function create(button, name) {
    await wrapper.find(sel(`file_browser-${button}-btn`)).trigger("click");
    await flushPromises();
    const input = inDocument(`${sel("file_browser-input-text_field")} input`);
    await input.setValue(name);
    await flushPromises();
    await new DOMWrapper(inDocument(sel("file_browser-dialog-dialog")).element.querySelector("button")).trigger("click");
    await flushPromises();
  }

  it("lists the files of the component directory", ()=>{
    expect(emit).toHaveBeenCalledWith("getFileList", "/proj", { path: dir, mode }, expect.any(Function));
    expect(tree()).toContain("existing.txt");
  });
  it.each([
    ["new_file", "createNewFile"],
    ["new_dir", "createNewDir"]
  ])("sends %s and shows the created ones next to the others", async (button, event)=>{
    await create(button, "test-a");
    await create(button, "test-b");
    expect(emit).toHaveBeenCalledWith(event, "/proj", `${dir}/test-a`, expect.any(Function));
    expect(emit).toHaveBeenCalledWith(event, "/proj", `${dir}/test-b`, expect.any(Function));
    expect(tree()).toContain("test-a");
    expect(tree()).toContain("test-b");
    expect(tree()).toContain("existing.txt");
  });
  it.each([
    ["new_file", "createNewFile", "test.txt"],
    ["new_dir", "createNewDir", "sub"]
  ])("creates with %s inside the selected directory", async (button, event, name)=>{
    await create("new_dir", "test-a");
    const dirLabel = wrapper.findAll(`${sel("file_browser-treeview-treeview")} .v-list-item`).find((e)=>{
      return e.text().includes("test-a");
    });
    await dirLabel.find(".v-list-item__content > div").trigger("click");
    await flushPromises();
    await create(button, name);
    expect(emit).toHaveBeenCalledWith(event, "/proj", `${dir}/test-a/${name}`, expect.any(Function));
    expect(tree()).toContain(name);
    //it is shown as a child of the directory, not next to it
    const items = wrapper.findComponent(FileBrowser).vm.items;
    expect(items.map((e)=>{
      return e.name;
    })).not.toContain(name);
    expect(items.find((e)=>{
      return e.name === "test-a";
    }).children.map((e)=>{
      return e.name;
    })).toEqual([name]);
  });
  it.each([
    ["new_file", "createNewFile"],
    ["new_dir", "createNewDir"]
  ])("does not allow ok in the %s dialog until the name is valid", async (button, event)=>{
    await wrapper.find(sel(`file_browser-${button}-btn`)).trigger("click");
    await flushPromises();
    const input = inDocument(`${sel("file_browser-input-text_field")} input`);
    const ok = inDocument(sel("file_browser-dialog-dialog")).element.querySelector("button");
    expect(ok.textContent).toContain("ok");
    expect(ok.disabled).toBe(true);

    for (const name of ["a*b", "a?b", "a:b"]) {
      await input.setValue(name);
      await flushPromises();
      expect(ok.disabled, name).toBe(true);
    }
    await input.setValue("valid");
    await flushPromises();
    expect(ok.disabled).toBe(false);
    expect(emit.mock.calls.map((c)=>{
      return c[0];
    })).not.toContain(event);
  });
  it("shows the expand icon next to an empty directory, and not next to a file", async ()=>{
    await create("new_dir", "empty");
    const items = wrapper.findAll(`${sel("file_browser-treeview-treeview")} .v-list-item`);
    const [dirItem, fileItem] = ["empty", "existing.txt"].map((name)=>{
      return items.find((e)=>{
        return e.text().includes(name);
      });
    });
    expect(dirItem.find(sel("inner_treeview-expand-icon")).exists()).toBe(true);
    expect(fileItem.find(sel("inner_treeview-expand-icon")).exists()).toBe(false);
  });
  it("does not create a file with the name of an existing one", async ()=>{
    await create("new_file", "existing.txt");
    expect(emit.mock.calls.map((c)=>{
      return c[0];
    })).not.toContain("createNewFile");
  });
  it("shows the files sent by the server after reopening (reload)", async ()=>{
    files.push({ path: dir, name: "test1", type: "file", islink: false }, { path: dir, name: "test2", type: "file", islink: false }, { path: dir, name: "d1", type: "dir", islink: false });
    wrapper.findComponent(FileBrowser).vm.getComponentDirRootFiles();
    await flushPromises();

    for (const name of ["existing.txt", "test1", "test2", "d1"]) {
      expect(tree()).toContain(name);
    }
  });
});
