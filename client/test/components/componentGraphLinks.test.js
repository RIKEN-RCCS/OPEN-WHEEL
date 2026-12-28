import { describe, it, expect, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import vuetify from "@/plugins/vuetify.js";
import SIO from "@/lib/socketIOWrapper.js";
import ComponentGraph from "@/components/componentGraph/componentGraph.vue";
import { calcSenderPos, calcRecieverPos } from "@/lib/utils.js";
import { plugColor } from "@/lib/constants.json";
import { stubEmitGlobal } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";
import { makeComponent } from "../helpers/components.js";
import { propertyPanelTypes } from "../helpers/property.js";

//control links for every component type (old Cypress E2E: link-connect, all-components-graph).
//as in componentGraph.test.js, coordinates are graph coordinates and hit testing is stubbed.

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
 * mount the graph with the given components
 * @param {object[]} descendants - components in the current workflow
 * @returns {Promise<object>} wrapper and emit spy
 */
async function mountGraph(descendants) {
  const emit = stubEmitGlobal();
  const store = resetStore({
    projectRootDir: "/proj",
    canvasWidth: 3000,
    canvasHeight: 3000,
    currentComponent: { ID: "wf0", type: "workflow", inputFiles: [], outputFiles: [], descendants }
  });
  const wrapper = mount(ComponentGraph, { attachTo: document.body, global: { plugins: [store, vuetify] } });
  await flushPromises();
  return { wrapper, emit };
}

/**
 * d attributes of the control links drawn on the graph
 * @param {object} wrapper - graph wrapper
 * @returns {string[]} d attributes
 */
function controlLinks(wrapper) {
  return wrapper.findAll("path").filter((p)=>{
    return p.attributes("stroke") === plugColor;
  })
    .map((p)=>{
      return p.attributes("d");
    });
}

/**
 * check if a link is drawn between the sender of src and the receiver of dst
 * @param {string[]} links - d attributes
 * @param {object} src - source component
 * @param {object} dst - destination component
 * @returns {boolean} true if drawn
 */
function hasLink(links, src, dst) {
  const s = calcSenderPos(src);
  const r = calcRecieverPos(dst.pos);
  return links.some((d)=>{
    return [s.x, s.y, r.x, r.y].every((v)=>{
      return d.includes(String(v));
    });
  });
}

//storage, hpciss, hpcisstar and source have no control sender; they are connected with a file link
const fileOnlyTypes = ["source", "storage", "hpciss", "hpcisstar"];
const controlTypes = propertyPanelTypes.filter((t)=>{
  return !fileOnlyTypes.includes(t);
});

describe.each(controlTypes)("control link from %s", (type)=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
    delete document.elementsFromPoint;
  });
  it("is drawn from the sender of the component to the receiver of the next one", async ()=>{
    const src = makeComponent(type, { ID: "S", name: "S", pos: { x: 100, y: 100 }, next: ["T"] });
    const dst = makeComponent("task", { ID: "T", name: "T", pos: { x: 300, y: 400 }, previous: ["S"] });
    ({ wrapper } = await mountGraph([src, dst]));
    expect(hasLink(controlLinks(wrapper), src, dst)).toBe(true);
  });
  it("is added with addLink when the sender plug is dragged onto a receiver", async ()=>{
    const src = makeComponent(type, { ID: "S", name: "S", pos: { x: 100, y: 100 } });
    const dst = makeComponent("task", { ID: "T", name: "T", pos: { x: 300, y: 400 } });
    let emit;
    ({ wrapper, emit } = await mountGraph([src, dst]));
    const receiver = wrapper.find("[data-component-id=\"T\"]").find("rect[data-droparea=\"true\"]").element;
    document.elementsFromPoint = ()=>{
      return [receiver];
    };
    const s = calcSenderPos(src);
    const svg = document.querySelector("svg#component-graph-svg");
    wrapper.find("[data-cy=\"S-sender\"]").element.firstElementChild.dispatchEvent(mouse("mousedown", s.x, s.y));
    svg.dispatchEvent(mouse("mousemove", 300, 390));
    svg.dispatchEvent(mouse("mouseup", 300, 390));
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("addLink", "/proj", "S", "T", false, "wf0", SIO.generalCallback);
  });
});

describe.each(fileOnlyTypes)("file link from %s", (type)=>{
  let wrapper;
  afterEach(()=>{
    wrapper.unmount();
    delete document.elementsFromPoint;
  });
  it("has no control sender", async ()=>{
    ({ wrapper } = await mountGraph([makeComponent(type, { ID: "S", name: "S", pos: { x: 100, y: 100 } })]));
    expect(wrapper.find("[data-cy=\"S-sender\"]").exists()).toBe(false);
  });
  it("is added with addFileLink when the output file plug is dragged onto another component", async ()=>{
    const src = makeComponent(type, { ID: "S", name: "S", pos: { x: 100, y: 100 }, outputFiles: [{ name: "out.dat", dst: [] }] });
    const dst = makeComponent("task", { ID: "T", name: "T", pos: { x: 300, y: 400 } });
    let emit;
    ({ wrapper, emit } = await mountGraph([src, dst]));
    const header = wrapper.find("[data-component-id=\"T\"]").find("[data-droparea=\"true\"]").element;
    document.elementsFromPoint = ()=>{
      return [header];
    };
    const svg = document.querySelector("svg#component-graph-svg");
    wrapper.find("[data-cy=\"S-fsender-0\"]").element.firstElementChild.dispatchEvent(mouse("mousedown", 150, 150));
    svg.dispatchEvent(mouse("mousemove", 320, 410));
    svg.dispatchEvent(mouse("mouseup", 320, 410));
    await flushPromises();
    expect(emit).toHaveBeenCalledWith("addFileLink", "/proj", "S", "out.dat", "T", "out.dat", "wf0", SIO.generalCallback);
  });
});

describe("workflow with every component type connected (dependency.cy.js)", ()=>{
  it("draws one control link between each pair of neighbours", async ()=>{
    //same set as the old E2E: all types except viewer, source, storage and stepjobTask
    const types = propertyPanelTypes.filter((t)=>{
      return !["viewer", "source", "storage", "stepjobTask"].includes(t);
    });
    const components = types.map((t, i)=>{
      return makeComponent(t, { ID: `C${i}`, name: `C${i}`, pos: { x: 100 + 200 * (i % 4), y: 100 + 250 * Math.floor(i / 4) } });
    });
    components.forEach((c, i)=>{
      if (i + 1 < components.length) {
        c.next = [components[i + 1].ID];
        components[i + 1].previous = [c.ID];
      }
    });
    const { wrapper } = await mountGraph(components);
    expect(wrapper.findAll("[data-cy=\"component-component_group-g\"]")).toHaveLength(components.length);
    const links = controlLinks(wrapper);
    for (let i = 0; i + 1 < components.length; i++) {
      expect(hasLink(links, components[i], components[i + 1]), `${components[i].type} -> ${components[i + 1].type}`).toBe(true);
    }
    wrapper.unmount();
  });
});
