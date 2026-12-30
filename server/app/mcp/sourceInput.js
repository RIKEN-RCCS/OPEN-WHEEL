/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//WHEEL side of sourceRequest.js: which component may receive the file, and where it goes.
import fs from "fs-extra";
import path from "node:path";
import { askCompatible, sourceRequests } from "./sourceRequest.js";
import { projectList } from "../db/db.js";
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { readComponentJsonByID } from "../core/componentJsonIO.js";

const requests = sourceRequests({
  async inspect(root, componentID) {
    const id = projectList.getID("path", root);
    const project = await getProjectJson(root);
    const dir = path.resolve(root, project.componentPath[componentID]);
    if (!id || project.state !== "preparing" || !dir.startsWith(root + path.sep)
      || await fs.realpath(dir) !== path.join(await fs.realpath(root), path.relative(root, dir))) throw Error("Invalid source directory");
    const component = await readComponentJsonByID(root, componentID);
    if (component.type !== "source" || component.ID !== componentID || !component.uploadOnDemand
      || projectList.getID("path", root) !== id) throw Error("Invalid source component");
    return { id, dir };
  },
  //As before our changes: the person may take any time, and the temporary directory may be on another disk.
  timeout: 2 ** 31 - 1,
  rename: (from, to)=>{ return fs.move(from, to, { overwrite: true }); }
});

export const sourceInput = {
  receive: requests.receive,
  ask: (socket, root, component)=>{ return askCompatible(requests, socket, root, component, 10000); }
};
