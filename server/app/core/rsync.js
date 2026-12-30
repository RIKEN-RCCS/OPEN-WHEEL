/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import fs from "fs-extra";
import { rsync } from "../mcp/collab_core/withoutShell.js";

/**
 * copy directory by rsync and overwrite existing files
 * @param {string} src - src directory
 * @param {string} dst - dst directory
 * @param {string[]} ignoreFiles - glob pattern which should not be coppied
 * @returns {Promise} - resolved when copy is done
 */
async function overwriteByRsync(src, dst, ignoreFiles = []) {
  const stats = await fs.stat(src);

  return rsync(ignoreFiles, `${src}${stats.isDirectory() ? "/" : ""}`, dst);
}

export { overwriteByRsync };
