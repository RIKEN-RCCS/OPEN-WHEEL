import { toRaw } from "vue";
import store from "@/store/index.js";

//state right after the store module is loaded; each test file gets a fresh module registry
const initialState = structuredClone(toRaw(store.state));

/**
 * reset the production store to its initial state and apply the given values
 * @param {object} [values] - state values to set (committed through the generated mutations)
 * @returns {object} the production store
 */
export function resetStore(values = {}) {
  store.replaceState(structuredClone(initialState));

  for (const [key, value] of Object.entries(values)) {
    store.commit(key, value);
  }
  return store;
}

export { store };
