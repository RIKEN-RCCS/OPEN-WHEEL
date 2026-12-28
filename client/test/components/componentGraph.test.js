import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import vuetify from "@/plugins/vuetify.js";
import SIO from "@/lib/socketIOWrapper.js";
import ComponentGraph from "@/components/componentGraph/componentGraph.vue";
import { calcSenderPos, calcRecieverPos, calcElseSenderPos } from "@/lib/utils.js";
import { plugColor, elsePlugColor } from "@/lib/constants.json";
import { stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";
import { makeComponent } from "../helpers/components.js";

//happy-dom has no layout: getScreenCTM is the identity, so coordinates are graph coordinates (no zoom or pan).
//Hit testing by position (elementsFromPoint) is stubbed here; real hit testing is checked in E2E (T4).

/**
 * build a graph: A -> B (control and file link), C (if) -> B, C -else-> D
 * @returns {object} components by name
 */
function buildGraph() {
  const A = makeComponent("task", { ID: "A", name: "A", pos: { x: 100, y: 100 }, next: ["B"], outputFiles: [{ name: "out.txt", dst: [{ dstNode: "B", dstName: "in.txt" }] }] });
  const B = makeComponent("task", { ID: "B", name: "B", pos: { x: 300, y: 300 }, previous: ["A", "C"], inputFiles: [{ name: "in.txt", src: [{ srcNode: "A", srcName: "out.txt" }] }] });
  const C = makeComponent("if", { ID: "C", name: "C", pos: { x: 500, y: 100 }, next: ["B"], else: ["D"] });
  const D = makeComponent("task", { ID: "D", name: "D", pos: { x: 600, y: 300 }, previous: ["C"] });
  return { A, B, C, D };
}

/**
 * create a mouse event at a position
 * @param {string} type - event type
 * @param {number} x - clientX
 * @param {number} y - clientY
 * @returns {MouseEvent} event
 */
function mouse(type, x, y) {
  return new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, screenX: x, screenY: y });
}

/**
 * dispatch the custom drop event that a dragged sender plug fires on a receiver
 * @param {object} wrapper - graph wrapper
 * @param {string} srcID - ID of the sender component
 * @param {string} dstID - ID of the receiver component
 */
function dropSenderOnReceiver(wrapper, srcID, dstID) {
  const receiver = wrapper.find(`[data-component-id="${dstID}"]`).find("rect[data-droparea=\"true\"]");
  receiver.element.dispatchEvent(new CustomEvent("drop", { detail: { type: "sender", isElse: false, componentID: srcID } }));
}

describe("workflow graph", ()=>{
  let wrapper;
  let emit;
  let graph;
  let store;
  beforeEach(async ()=>{
    emit = stubEmitGlobal();
    graph = buildGraph();
    store = resetStore({
      projectRootDir: "/proj",
      canvasWidth: 1200,
      canvasHeight: 800,
      currentComponent: { ID: "wf0", type: "workflow", inputFiles: [], outputFiles: [], descendants: Object.values(graph) }
    });
    wrapper = mount(ComponentGraph, { attachTo: document.body, global: { plugins: [store, vuetify] } });
    await flushPromises();
  });
  afterEach(()=>{
    wrapper.unmount();
    delete document.elementsFromPoint;
  });

  it("renders one group per component", ()=>{
    expect(wrapper.findAll("[data-cy=\"component-component_group-g\"]")).toHaveLength(4);
  });
  it("draws the control link from the sender of A to the receiver of B", ()=>{
    const s = calcSenderPos(graph.A);
    const r = calcRecieverPos(graph.B.pos);
    const paths = wrapper.findAll("path").filter((p)=>{
      return p.attributes("stroke") === plugColor;
    });
    const ds = paths.map((p)=>{
      return p.attributes("d");
    });
    expect(ds.some((d)=>{
      return d.includes(String(s.x)) && d.includes(String(s.y)) && d.includes(String(r.x)) && d.includes(String(r.y));
    })).toBe(true);
  });
  it("draws the else link of the if component in the else color", ()=>{
    const s = calcElseSenderPos(graph.C);
    const ds = wrapper.findAll("path").filter((p)=>{
      return p.attributes("stroke") === elsePlugColor;
    })
      .map((p)=>{
        return p.attributes("d");
      });
    expect(ds.some((d)=>{
      return d.includes(String(s.x)) && d.includes(String(s.y));
    })).toBe(true);
  });
  it("draws the file link from A:out.txt to B:in.txt", ()=>{
    expect(wrapper.vm.fileLinkGraph).toHaveLength(1);
    expect(wrapper.vm.fileLinkGraph[0]).toMatchObject({ src: "A", srcName: "out.txt", dst: "B", dstName: "in.txt" });
  });
  it("sends addLink when a sender is dropped on a receiver", async ()=>{
    dropSenderOnReceiver(wrapper, "A", "D");
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("addLink", "/proj", "A", "D", false, "wf0", SIO.generalCallback);
  });
  it("does not send addLink in read-only mode", async ()=>{
    store.commit("readOnly", true);
    dropSenderOnReceiver(wrapper, "A", "D");
    await flushPromises();
    expect(emit.mock.calls.map((c)=>{
      return c[0];
    })).not.toContain("addLink");
  });
  it("selects a component when it is clicked", async ()=>{
    await wrapper.find("[data-component-id=\"B\"]").trigger("click");
    expect(store.state.selectedComponent.ID).toBe("B");
  });
  it("sends updateComponentPos with the moved position when a component is dragged", async ()=>{
    const svg = document.querySelector("svg#component-graph-svg");
    wrapper.find("[data-component-id=\"B\"]").element.dispatchEvent(mouse("mousedown", 300, 300));
    svg.dispatchEvent(mouse("mousemove", 350, 340));
    svg.dispatchEvent(mouse("mouseup", 350, 340));
    await flushPromises();
    const call = emit.mock.calls.find((c)=>{
      return c[0] === "updateComponentPos";
    });
    expect(call?.[3]).toEqual({ x: 350, y: 340 });
  });
  it("sends addLink when a sender plug is dragged onto a receiver", async ()=>{
    const svg = document.querySelector("svg#component-graph-svg");
    const receiver = wrapper.find("[data-component-id=\"D\"]").find("rect[data-droparea=\"true\"]").element;
    document.elementsFromPoint = ()=>{
      return [receiver];
    };
    const plug = wrapper.find("[data-cy=\"A-sender\"]").element.firstElementChild;
    plug.dispatchEvent(mouse("mousedown", 100, 120));
    svg.dispatchEvent(mouse("mousemove", 600, 290));
    svg.dispatchEvent(mouse("mouseup", 600, 290));
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("addLink", "/proj", "A", "D", false, "wf0", SIO.generalCallback);
  });
});
