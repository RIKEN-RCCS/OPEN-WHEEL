/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//the state of a workflow or stepjob (and of the instances of loops and PS) is decided from the
//state of its direct children which are written in their component JSON files
import path from "path";
import { getChildren } from "./workflowUtil.js";
import { readComponentJson, writeComponentJson } from "./componentJsonIO.js";

export const _internal = {
  getChildren,
  readComponentJson,
  writeComponentJson
};

/**
 * check if the component is put into the run without any other component (initial component).
 * it is used only for a component which depends on nothing (see isInitialComponent() in
 * workflowComponent.js)
 * @param {object} component - component which has no previous component and no connected inputFile
 * @returns {boolean} -
 */
function isInitialWithoutSource(component) {
  if (["storage", "hpciss", "hpcisstar", "source"].includes(component.type)) {
    return (component.outputFiles || []).some((outputFile)=>{
      return Array.isArray(outputFile.dst) && outputFile.dst.length > 0;
    });
  }
  return true;
}

/**
 * check if the component is behind an if, to which the files are not delivered by the components
 * other than the if side (see _getBehindIfComponentList() in dispatcher.js)
 * @param {object} component - component
 * @param {Map<string, object>} siblings - components in the same directory by ID
 * @returns {boolean} -
 */
function isDirectlyBehindIf(component, siblings) {
  if (["viewer", "storage"].includes(component.type)) {
    return false;
  }
  return (component.previous || []).some((ID)=>{
    const previous = siblings.get(ID);
    return previous && previous.type === "if";
  });
}

/**
 * check if it is decided that the component will not be run: it is disabled, or it is
 * not-started and no component will put it into the run any more. a component is put into the
 * run by a finished previous component (an if puts only the side it chose) and by a finished
 * component which delivers a file to it (not to a component directly behind an if). a component
 * which depends on nothing is put into the run at the start, except for a storage and a source
 * which have no file to deliver.
 * @param {object} component - component
 * @param {Map<string, object>} siblings - components in the same directory by ID
 * @param {Set<string>} visited - IDs of the components already checked (to stop at a cycle)
 * @returns {boolean} -
 */
function isDecidedNotToRun(component, siblings, visited = new Set()) {
  if (component.disable) {
    return true;
  }
  if (component.state !== "not-started" || visited.has(component.ID)) {
    return false;
  }
  visited.add(component.ID);
  const controlSources = Array.isArray(component.previous) ? component.previous : [];
  const fileSources = [];
  for (const inputFile of component.inputFiles || []) {
    for (const src of inputFile.src || []) {
      if (src.srcNode !== component.parent && src.srcNode !== "parent") {
        fileSources.push(src.srcNode);
      }
    }
  }
  if (controlSources.length === 0 && fileSources.length === 0) {
    return !isInitialWithoutSource(component);
  }
  //true if the source may still put this component into the run
  const mayPut = (ID, isFileSource)=>{
    const source = siblings.get(ID);
    if (!source || isDecidedNotToRun(source, siblings, visited)) {
      return false;
    }
    if (["failed", "unknown"].includes(source.state)) {
      return false;
    }
    if (source.state !== "finished") {
      return true;
    }
    if (isFileSource) {
      return !isDirectlyBehindIf(component, siblings);
    }
    if (source.type === "if" && typeof source.conditionResult === "boolean") {
      const chosen = source.conditionResult ? source.next : source.else;
      return Array.isArray(chosen) && chosen.includes(component.ID);
    }
    return true;
  };
  return !controlSources.some((ID)=>{
    return mayPut(ID, false);
  }) && !fileSources.some((ID)=>{
    return mayPut(ID, true);
  });
}

/**
 * decide the state from the direct children. disabled children and the children which are
 * decided not to be run (no component puts them into the run any more: on the side of an if
 * which was not chosen, behind a disabled component and so on, see isDecidedNotToRun()) and the
 * children left not-started in a trip where break or continue was met are not counted.
 * @param {object[]} children - component JSON of the direct children
 * @returns {string} - unknown, failed, running (not all the children are finished) or finished
 */
export function decideStateFromChildren(children) {
  const siblings = new Map(children.map((e)=>{
    return [e.ID, e];
  }));
  const jumped = children.some((e)=>{
    return ["break", "continue"].includes(e.type) && e.state === "finished" && e.conditionResult === true;
  });
  const counted = children.filter((e)=>{
    if (jumped && e.state === "not-started") {
      return false;
    }
    return !isDecidedNotToRun(e, siblings);
  });
  if (counted.some((e)=>{
    return e.state === "unknown";
  })) {
    return "unknown";
  }
  if (counted.some((e)=>{
    return e.state === "failed";
  })) {
    return "failed";
  }
  if (counted.some((e)=>{
    return e.state !== "finished";
  })) {
    return "running";
  }
  return "finished";
}

/**
 * decide the state of the component in the directory from its direct children on the disk
 * @param {string} projectRootDir - project's root path
 * @param {string} dir - directory of the workflow, stepjob or the instance of a loop or PS
 * @returns {Promise<string>} - unknown, failed, running or finished
 */
export async function getStateFromChildren(projectRootDir, dir) {
  return decideStateFromChildren(await _internal.getChildren(projectRootDir, dir, true));
}

/**
 * get the project state from the state of the root workflow. the project is stopped if the root
 * workflow is not finished when the run is over (stopped is not used for components)
 * @param {string} rootState - state of the root workflow
 * @returns {string} - project state
 */
export function getProjectStateFromRoot(rootState) {
  return ["finished", "failed", "unknown"].includes(rootState) ? rootState : "stopped";
}

/**
 * write the state of the ancestors of the component again, from the bottom to the root, by the
 * same rule as the end of the dispatcher. it is used where no dispatcher is running (leaving
 * holding). loops and PS are not written (they have their own end process), so the ancestors
 * above them are not finished.
 * @param {string} projectRootDir - project's root path
 * @param {string} componentDir - directory of the component whose state is settled
 * @returns {Promise<string>} - state of the root workflow
 */
export async function updateAncestorsState(projectRootDir, componentDir) {
  const root = path.resolve(projectRootDir);
  let dir = path.resolve(componentDir);
  let state;
  while (dir !== root) {
    dir = path.dirname(dir);
    if (path.relative(root, dir).startsWith("..")) {
      break;
    }
    const component = await _internal.readComponentJson(dir);
    if (!["workflow", "stepjob"].includes(component.type) && !component.subComponent) {
      state = component.state;
      continue;
    }
    state = await getStateFromChildren(projectRootDir, dir);
    if (component.state !== state) {
      component.state = state;
      await _internal.writeComponentJson(projectRootDir, dir, component, true);
    }
  }
  return state;
}
