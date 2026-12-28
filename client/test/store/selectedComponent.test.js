import { describe, it, expect, beforeEach } from "vitest";
import { resetStore } from "../helpers/store.js";

//the working copy of the selected component when the same component comes again from the server
//(a workflow event), as the old E2E ran it through the property panel
describe("selectedComponent in the store", ()=>{
  let store;
  const component = {
    ID: "task0ID",
    name: "task0",
    type: "task",
    description: "saved",
    outputFiles: [{ name: "a", dst: [] }],
    inputFiles: []
  };
  beforeEach(async ()=>{
    store = resetStore({ projectRootDir: "/proj", currentComponent: { ID: "wf0", type: "workflow" } });
    await store.dispatch("selectedComponent", structuredClone(component));
    //the user edits the description in the property panel
    store.state.copySelectedComponent.description = "edited";
  });

  it("keeps the edits and takes the files from the server", async ()=>{
    const fromServer = { ...structuredClone(component), outputFiles: [{ name: "b", dst: [] }], inputFiles: [{ name: "c", src: [] }] };
    await store.dispatch("selectedComponent", fromServer);
    expect(store.state.copySelectedComponent.description).toBe("edited");
    expect(store.state.copySelectedComponent.outputFiles).toEqual([{ name: "b", dst: [] }]);
    expect(store.state.copySelectedComponent.inputFiles).toEqual([{ name: "c", src: [] }]);
  });

  it("discards the edits when the component is cleaned", async ()=>{
    store.commit("cleaningComponentID", component.ID);
    await store.dispatch("selectedComponent", structuredClone(component));
    expect(store.state.copySelectedComponent.description).toBe("saved");
    expect(store.state.cleaningComponentID).toBeNull();
  });
});
