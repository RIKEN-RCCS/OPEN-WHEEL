import components from "../fixtures/components.json";

let serial = 0;

/**
 * create a component object with the same shape as the server's componentFactory
 * @param {string} type - component type (task, foreach, parameterStudy, ...)
 * @param {object} [values] - properties to override
 * @returns {object} component
 */
export function makeComponent(type, values = {}) {
  if (!components[type]) {
    throw new Error(`unknown component type: ${type}`);
  }
  serial += 1;
  return {
    ...structuredClone(components[type]),
    ID: `${type}-${serial}`,
    name: `${type}${serial}`,
    parent: "wf0",
    ...values
  };
}

export const componentTypes = Object.keys(components);
