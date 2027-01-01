import { it, expect, afterAll } from "vitest";
import { flushPromises } from "@vue/test-utils";
import SIO from "@/lib/socketIOWrapper.js";
import { makeComponent } from "../helpers/components.js";
import { mountInApp } from "../helpers/mount.js";
import { resetStore } from "../helpers/store.js";

//editHold.js takes SIO.emitGlobal over when it is loaded, so the editor is imported after the stand-in for the server.
const original = SIO.emitGlobal;
afterAll(()=>{
  SIO.emitGlobal = original;
});

it("text editor tells the server that a person is typing, and that the file was closed", async ()=>{
  const sent = [];
  SIO.emitGlobal = (event, ...args)=>{
    sent.push([event, args[0]]);
    if (event === "getComponentHolds")
      args.at(-1)({ seconds: 30, held: [] });
  };
  const holds = ()=>{
    return sent.filter(([event])=>{
      return event.endsWith("FileEdit");
    });
  };
  const { default: TabEditor } = await import("@/components/rapid/tabEditor.vue");
  const { startEditHold } = await import("@/lib/editHold.js");
  const task = makeComponent("task", { name: "a" });
  const store = resetStore({ projectRootDir: "/proj", componentPath: { [task.ID]: "./a" }, selectedComponent: task });
  const listeners = {};
  startEditHold(store, (event, listener)=>{
    listeners[event] = listener;
  });
  listeners.connect();
  const wrapper = await mountInApp(TabEditor, { store, props: { readOnly: false }, attachTo: document.body });
  const editor = wrapper.findComponent(TabEditor).vm;
  for (const filename of ["run.sh", "other.sh"])
    editor.onFile({ filename, dirname: "/proj/a", content: "first\n" });
  await flushPromises();
  expect(holds()).toEqual([]); //opening a file is not editing it

  editor.files[1].editorSession.insert({ row: 0, column: 0 }, "x");
  editor.files[1].editorSession.insert({ row: 0, column: 0 }, "y");
  expect(holds()).toEqual([["holdFileEdit", "/proj/a"]]);

  editor.closeTab(1);
  expect(holds()).toHaveLength(1); //another file of the folder is still open
  editor.closeTab(0);
  expect(holds().at(-1)).toEqual(["releaseFileEdit", "/proj/a"]);
  wrapper.unmount();
});
