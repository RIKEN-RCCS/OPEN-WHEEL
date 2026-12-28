/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//T2 part of the Cypress E2E of the status icons of a finished PS (deleted): the status icon is drawn
//from the state in the component JSON. That the PS and the task in its template get "finished"
//is checked by server/test/app/core/tutorialScenarios.js (T1).
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import StatusIcon from "../../src/components/componentGraph/statusIcon.vue";
import imgFinished from "../../src/assets/img_stateDone.png";
import imgRunning from "../../src/assets/img_statePlay.png";
import imgError from "../../src/assets/img_error.png";

/**
 * mount status icon
 * @param {object} props - props other than position
 * @returns {object} - wrapper
 */
function mountIcon(props) {
  return mount(StatusIcon, { props: { x: 10, y: 10, ...props } });
}

describe("statusIcon", ()=>{
  it("should not show the state image for not-started component", ()=>{
    const wrapper = mountIcon({ state: "not-started" });
    expect(wrapper.find("image").exists()).toBe(false);
  });
  it.each([
    ["finished", imgFinished],
    ["running", imgRunning],
    ["failed", imgError]
  ])("should show the image for %s task", (state, img)=>{
    const wrapper = mountIcon({ state });
    expect(wrapper.find("image").attributes("href")).toBe(img);
  });
  it("should show the finished image and a full green circle for a finished PS", ()=>{
    const wrapper = mountIcon({ state: "finished", numTotal: 1, numFinished: 1, numFailed: 0 });
    expect(wrapper.find("image").attributes("href")).toBe(imgFinished);
    const fills = wrapper.findAll("circle").map((c)=>{
      return c.attributes("fill");
    });
    expect(fills).toContain("#88BB00");
    expect(fills).not.toContain("#E60000");
  });
  it("should show the running image for a PS which has no finished instance yet", ()=>{
    const wrapper = mountIcon({ state: "running", numTotal: 3, numFinished: 0, numFailed: 0 });
    expect(wrapper.find("image").attributes("href")).toBe(imgRunning);
    expect(wrapper.findAll("path")).toHaveLength(2);
  });
});
