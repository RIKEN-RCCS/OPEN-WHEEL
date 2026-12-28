import { vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import vuetify from "@/plugins/vuetify.js";
import router from "@/router/index.js";
import SIO from "@/lib/socketIOWrapper.js";
import Workflow from "@/components/Workflow.vue";
import { stubEmitGlobal } from "./mount.js";
import { resetStore } from "./store.js";

/**
 * mount the whole workflow screen, as workflow.js does, with Socket.IO replaced
 * @param {object} [options] - options
 * @param {object} [options.handlers] - replies to emitGlobal requests (see stubEmitGlobal)
 * @returns {Promise<object>} wrapper, store, emit spy and the listeners registered with SIO.onGlobal
 */
export async function mountWorkflowPage({ handlers = {} } = {}) {
  document.cookie = "socketIOPath=/";
  document.cookie = "root=wf0";
  document.cookie = "rootDir=/proj";
  document.cookie = "pathSep=/";
  sessionStorage.setItem("projectRootDir", "/proj");
  const listeners = {};
  vi.spyOn(SIO, "init").mockImplementation(()=>{});
  vi.spyOn(SIO, "onGlobal").mockImplementation((event, cb)=>{
    listeners[event] = cb;
  });
  vi.spyOn(SIO, "off").mockImplementation(()=>{});
  vi.spyOn(SIO, "onConnect").mockImplementation(()=>{});
  vi.spyOn(SIO, "onDisconnect").mockImplementation(()=>{});
  const emit = stubEmitGlobal(handlers);
  const store = resetStore({});
  router.push("/graph");
  await router.isReady();
  const wrapper = mount(Workflow, { attachTo: document.body, global: { plugins: [store, vuetify, router] } });
  await flushPromises();
  return { wrapper, store, emit, listeners };
}
