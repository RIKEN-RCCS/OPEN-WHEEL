/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//the state of a workflow or stepjob (and of the instances of loops and PS) is decided from the
//state of its direct children which are written in their component JSON files
//(not implemented yet)

/**
 * decide the state from the direct children
 * @returns {undefined} - not implemented yet
 */
export function decideStateFromChildren() {
  return undefined;
}

/**
 * get the project state from the state of the root workflow
 * @returns {undefined} - not implemented yet
 */
export function getProjectStateFromRoot() {
  return undefined;
}

/**
 * write the state of the ancestors of the component again
 * @returns {Promise<undefined>} - not implemented yet
 */
export async function updateAncestorsState() {
  return undefined;
}
