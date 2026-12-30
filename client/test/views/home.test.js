import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, flushPromises, DOMWrapper } from "@vue/test-utils";
import vuetify from "@/plugins/vuetify.js";
import SIO from "@/lib/socketIOWrapper.js";
import Home from "@/components/Home.vue";
import { sel, stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";

//home screen (old Cypress E2E: home). The operations on the server (creating, renaming and removing the
//project files) are checked by the server tests (T1); here, what the screen sends and shows.

const projects = [
  { id: "p1", editRevision: 3, name: "TestProject", description: "TestDescription", path: "/home/user/TestProject.wheel", state: "not-started" },
  { id: "p2", name: "TestProject2", description: "TestDescription2", path: "/home/user/TestProject2.wheel", state: "not-started" }
];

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

describe("home screen", ()=>{
  let wrapper;
  let emit;
  let listeners;
  beforeEach(async ()=>{
    document.cookie = "pathSep=/";
    document.cookie = "home=/home/user";
    document.cookie = "socketIOPath=/";
    listeners = {};
    vi.spyOn(SIO, "init").mockImplementation(()=>{});
    vi.spyOn(SIO, "onGlobal").mockImplementation((event, cb)=>{
      listeners[event] = cb;
    });
    vi.spyOn(SIO, "off").mockImplementation(()=>{});
    emit = stubEmitGlobal({
      getProjectList: ()=>{
        return structuredClone(projects);
      },
      getHostList: ()=>{
        return [];
      },
      getFileList: (root, msg)=>{
        return msg.path === "/home/user/TestProject.wheel"
          ? [{ path: "/home/user/TestProject.wheel", name: "prj.wheel.json", type: "file", islink: false }]
          : [{ path: "/home/user", name: "TestProject.wheel", type: "dir", islink: false }];
      },
      addProject: ()=>{
        return true;
      },
      renameProject: ()=>{
        return true;
      },
      updateProjectDescription: ()=>{
        return true;
      },
      removeProjects: ()=>{
        return true;
      },
      removeProjectsFromList: ()=>{
        return true;
      }
    });
    const store = resetStore({});
    //the export dialog is not under test here. It also throws when the selection is cleared
    //(exportDialog.vue reads projectJson.exporter while projectJson is null), which happens after removing.
    wrapper = mount(Home, { attachTo: document.body, global: { plugins: [store, vuetify], stubs: { exportDialog: true } } });
    await flushPromises();
  });
  afterEach(()=>{
    wrapper.unmount();
  });

  /**
   * checkboxes of the rows of the project list
   * @returns {object[]} wrappers of the checkboxes
   */
  function rowCheckboxes() {
    return wrapper.findAll(`${sel("home-project_list-data_table")} tbody input[type="checkbox"]`);
  }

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

  it("lists the projects with name, description and path", ()=>{
    const table = wrapper.find(sel("home-project_list-data_table"));
    expect(table.findAll(sel("home-project_name-btn")).map((e)=>{
      return e.text();
    })).toEqual(["TestProject", "TestProject2"]);
    expect(table.find(sel("home-project_description-btn")).text()).toContain("TestDescription");
    expect(table.find(sel("home-path-span")).text()).toBe("/home/user/TestProject.wheel");
  });
  it("opens the workflow screen of the selected project with OPEN", async ()=>{
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(()=>{});
    await rowCheckboxes()[0].trigger("click");
    await wrapper.find(sel("home-open-btn")).trigger("click");
    expect(submit).toHaveBeenCalledTimes(1);
    const form = submit.mock.contexts[0];
    expect(form.getAttribute("action")).toBe("./workflow");
    expect(form.querySelector("input[name=\"project\"]").value).toBe("/home/user/TestProject.wheel");
    form.remove();
  });
  it("selects only one project at a time without batch mode", async ()=>{
    const boxes = rowCheckboxes();
    await boxes[0].trigger("click");
    await boxes[1].trigger("click");
    await flushPromises();
    expect(rowCheckboxes().map((e)=>{
      return e.element.checked;
    })).toEqual([false, true]);
  });
  it("selects multiple projects in batch mode", async ()=>{
    await wrapper.find(`${sel("home-batch_mode-btn")} input`).setValue(true);
    await flushPromises();
    const boxes = rowCheckboxes();
    await boxes[0].trigger("click");
    await boxes[1].trigger("click");
    await flushPromises();
    expect(rowCheckboxes().map((e)=>{
      return e.element.checked;
    })).toEqual([true, true]);
  });
  it("shows the navigation drawer with the hamburger button", async ()=>{
    await wrapper.find(sel("tool_bar-navi-icon")).trigger("click");
    await flushPromises();
    expect(inDocument(sel("navigation-manage_remote_host-btn")).exists()).toBe(true);
    expect(inDocument(sel("navigation-user_guide_editor-btn")).exists()).toBe(true);
  });
  it("opens the remote host settings from the navigation drawer and goes back to the home screen with close", async ()=>{
    await wrapper.find(sel("tool_bar-navi-icon")).trigger("click");
    await flushPromises();
    await inDocument(sel("navigation-manage_remote_host-btn")).trigger("click");
    await flushPromises();
    expect(inDocument(sel("remotehost-items-data_table")).exists()).toBe(true);
    await inDocument(sel("home-remote_host_close-btn")).trigger("click");
    await flushPromises();
    //a closed dialog may stay in the DOM until its transition ends, so check that it is no longer active
    const table = document.querySelector(sel("remotehost-items-data_table"));
    expect(table === null || !table.closest(".v-overlay").classList.contains("v-overlay--active")).toBe(true);
    expect(wrapper.find(sel("home-open-btn")).exists()).toBe(true);
  });

  describe("new project", ()=>{
    beforeEach(async ()=>{
      await wrapper.find(sel("home-new-btn")).trigger("click");
      await flushPromises();
    });
    it("opens the create new project dialog with NEW", ()=>{
      expect(inDocument(sel("home-create_new_project-title")).text()).toBe("create new project");
    });
    it("shows the directories in the dialog and the files in a project directory", async ()=>{
      const browser = inDocument(sel("home-file_browser-file_browser"));
      expect(browser.text()).toContain("TestProject.wheel");
      await new DOMWrapper(browser.find(sel("inner_treeview-expand-icon")).element.parentElement).trigger("click");
      await flushPromises();
      expect(inDocument(sel("home-file_browser-file_browser")).text()).toContain("prj.wheel.json");
    });
    it("sends addProject with the entered name and description when create is clicked", async ()=>{
      await inDocument(`${sel("home-project_name-text_field")} input`).setValue("NewProject");
      await inDocument(`${sel("home-project_description-textarea")} textarea`).setValue("NewDescription");
      expect(inDocument(`${sel("home-project_name-text_field")} input`).element.value).toBe("NewProject");
      expect(inDocument(`${sel("home-project_description-textarea")} textarea`).element.value).toBe("NewDescription");
      await inDocument(sel("buttons-create-btn")).trigger("click");
      await flushPromises();
      expect(sent("addProject")).toEqual([["addProject", "/home/user/NewProject", "NewDescription", expect.any(Function)]]);
    });
    it("cannot create a project without a name", ()=>{
      expect(inDocument(sel("buttons-create-btn")).attributes("disabled")).toBeDefined();
    });
  });

  describe("rename and description", ()=>{
    it("shows the name field when the project name is clicked, and sends renameProject on enter", async ()=>{
      await wrapper.find(sel("home-project_name-btn")).trigger("click");
      await flushPromises();
      const input = inDocument(`${sel("home-project_name-text_field")} input`);
      expect(input.element.value).toBe("TestProject");
      await input.setValue("changeProjectName");
      await input.trigger("keyup", { key: "Enter" });
      await flushPromises();
      expect(sent("renameProject")).toEqual([["renameProject", "p1", "changeProjectName", "/home/user/TestProject.wheel", { id: "p1", revision: 3 }, expect.any(Function)]]);
    });
    it("shows the renamed project when the server sends the new list", async ()=>{
      const renamed = structuredClone(projects);
      renamed[0].name = "changeProjectName";
      listeners.projectList(renamed);
      await flushPromises();
      expect(wrapper.find(sel("home-project_name-btn")).text()).toBe("changeProjectName");
    });
    it("shows the description field when the description is clicked, and sends updateProjectDescription with OK", async ()=>{
      await wrapper.find(sel("home-project_description-btn")).trigger("click");
      await flushPromises();
      const textarea = inDocument(`${sel("home-project_description-textarea")} textarea`);
      expect(textarea.element.value).toBe("TestDescription");
      await textarea.setValue("change-TestDescription");
      await inDocument(sel("home-project_description_textarea_ok-btn")).trigger("click");
      await flushPromises();
      expect(sent("updateProjectDescription")).toEqual([["updateProjectDescription", "/home/user/TestProject.wheel", "change-TestDescription", { id: "p1", revision: 3 }, expect.any(Function)]]);
      //the list is read again after the update
      expect(sent("getProjectList").length).toBeGreaterThan(1);
    });
  });

  describe.each([
    ["REMOVE", "home-remove-btn", "removeProjects"],
    ["REMOVE FROM LIST", "home-remove_from_list-btn", "removeProjectsFromList"]
  ])("%s", (label, button, event)=>{
    it("sends the selected project after the confirmation", async ()=>{
      await rowCheckboxes()[0].trigger("click");
      await wrapper.find(sel(button)).trigger("click");
      await flushPromises();
      await inDocument(sel("buttons-remove-btn")).trigger("click");
      await flushPromises();
      expect(sent(event)).toEqual([[event, ["p1"], expect.any(Function)]]);
    });
    it("sends all the selected projects in batch mode", async ()=>{
      await wrapper.find(`${sel("home-batch_mode-btn")} input`).setValue(true);
      await flushPromises();

      for (const box of rowCheckboxes()) {
        await box.trigger("click");
      }
      await wrapper.find(sel(button)).trigger("click");
      await flushPromises();
      await inDocument(sel("buttons-remove-btn")).trigger("click");
      await flushPromises();
      expect(sent(event)).toEqual([[event, ["p1", "p2"], expect.any(Function)]]);
    });
  });
  it("removes a project from the list when the server sends the new list", async ()=>{
    listeners.projectList([structuredClone(projects[1])]);
    await flushPromises();
    expect(wrapper.text()).not.toContain("TestDescription\n");
    expect(wrapper.findAll(sel("home-project_name-btn")).map((e)=>{
      return e.text();
    })).toEqual(["TestProject2"]);
  });
});
