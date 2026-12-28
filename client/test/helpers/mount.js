import { defineComponent, h } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { VApp, VMain } from "vuetify/components";
import { vi } from "vitest";
import vuetify from "@/plugins/vuetify.js";
import SIO from "@/lib/socketIOWrapper.js";

/**
 * build a data-cy attribute selector
 * @param {string} name - value of data-cy
 * @returns {string} CSS selector
 */
export function sel(name) {
  return `[data-cy="${name}"]`;
}

/**
 * mount a component inside v-app / v-main, as in the application
 * @param {object} component - Vue component to mount
 * @param {object} options - options
 * @param {object} options.store - Vuex store
 * @param {object} [options.props] - props for the component
 * @returns {Promise<object>} VTU wrapper of the root (the app wrapper)
 */
export async function mountInApp(component, { store, props = {} }) {
  const Wrapped = defineComponent({
    render: ()=>{
      return h(VApp, null, {
        default: ()=>{
          return h(VMain, null, {
            default: ()=>{
              return h(component, props);
            }
          });
        }
      });
    }
  });
  const wrapper = mount(Wrapped, {
    attachTo: document.body,
    global: { plugins: [store, vuetify] }
  });
  await flushPromises();
  return wrapper;
}

/**
 * replace SIO.emitGlobal with a spy. Requests that have a callback are answered by handlers[event].
 * @param {object} [handlers] - map from event name to a function that returns the reply
 * @returns {object} the vitest spy
 */
export function stubEmitGlobal(handlers = {}) {
  return vi.spyOn(SIO, "emitGlobal").mockImplementation((event, ...args)=>{
    const cb = args.findLast((e)=>{
      return typeof e === "function";
    });
    if (typeof handlers[event] === "function" && typeof cb === "function") {
      cb(handlers[event](...args));
    }
  });
}
