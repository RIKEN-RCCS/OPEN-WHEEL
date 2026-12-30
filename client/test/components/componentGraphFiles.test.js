/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import vuetify from "@/plugins/vuetify.js";
import ComponentGraph from "@/components/componentGraph/componentGraph.vue";
import { stubEmitGlobal, sel } from "../helpers/mount.js";
import { propertyPanelTypes } from "../helpers/property.js";
import { resetStore } from "../helpers/store.js";
import { makeComponent } from "../helpers/components.js";

//names of input files / output files in the boxes of the graph (old Cypress E2E: prop-reflect and
//transfer-setting of every component type). source has neither, viewer has only input files.
const cases = propertyPanelTypes
  .filter((type)=>{
    return type !== "source";
  })
  .flatMap((type)=>{
    return type === "viewer" ? [{ type, prop: "inputFiles" }] : [{ type, prop: "inputFiles" }, { type, prop: "outputFiles" }];
  });
const file = { inputFiles: { name: "in.dat", src: [] }, outputFiles: { name: "out.dat", dst: [] } };

describe.each(cases)("$prop on the graph ($type)", ({ type, prop })=>{
  const { name } = file[prop];
  let wrapper;
  let store;
  let component;

  /**
   * show the workflow as the server sends it after a change of the file list
   * @param {object[]} files - input files or output files of the component
   */
  async function receive(files) {
    store.commit("currentComponent", {
      ID: "wf0",
      type: "workflow",
      inputFiles: [],
      outputFiles: [],
      descendants: [{ ...component, [prop]: files }]
    });
    await flushPromises();
  }

  /**
   * texts in the box of the component
   * @returns {string[]} name of the component and names of the files
   */
  function texts() {
    return wrapper.find(`[data-component-id="${component.ID}"]`).findAll(sel("text-title"))
      .map((e)=>{
        return e.text();
      });
  }
  beforeEach(async ()=>{
    stubEmitGlobal();
    component = makeComponent(type, { name: "comp0", pos: { x: 300, y: 300 }, inputFiles: [], outputFiles: [] });
    store = resetStore({ projectRootDir: "/proj", canvasWidth: 1200, canvasHeight: 800 });
    await receive([]);
    wrapper = mount(ComponentGraph, { attachTo: document.body, global: { plugins: [store, vuetify] } });
    await flushPromises();
  });
  afterEach(()=>{
    wrapper.unmount();
  });
  it("shows the name of an added file in the box of the component", async ()=>{
    expect(texts()).not.toContain(name);
    await receive([file[prop]]);
    expect(texts()).toContain(name);
  });
  it("does not show the name any more after the file is removed", async ()=>{
    await receive([file[prop], { ...file[prop], name: "other" }]);
    expect(texts()).toEqual(expect.arrayContaining([name, "other"]));
    await receive([{ ...file[prop], name: "other" }]);
    expect(texts()).not.toContain(name);
    expect(texts()).toContain("other");
  });
});
