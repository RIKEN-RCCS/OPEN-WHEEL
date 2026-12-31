/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { loginOfPerson } from "../agent_relay/runKeys.js";
import * as remoteShell from "../mcp/collab_core/remoteShell.js";
import fs from "fs-extra";
import path from "path";
import { getLogger } from "../logSettings.js";
import { within } from "../mcp/collab_core/runPlaces.js";
import { rsyncExcludeOptionOfWheelSystemFiles } from "../db/db.js";
import { getSsh, getSshHostinfo } from "./sshManager.js";
import { gfpcopy, gfptarExtract } from "./gfarmOperator.js";

const _internal = {
  fs,
  getLogger,
  getSsh,
  getSshHostinfo
};

/**
 * deliver src to dst
 * @param {string} src - absolute path of src path
 * @param {string} dst - absolute path of dst path
 * @param {boolean} forceCopy - use copy instead of symlink
 */
async function deliverFile(src, dst, forceCopy = false) {
  const stats = await _internal.fs.lstat(src);
  const type = stats.isDirectory() ? "dir" : "file";
  try {
    if (forceCopy) {
      await _internal.fs.copy(src, dst, { overwrite: true });
      return { type: "copy", src, dst };
    }
    await _internal.fs.remove(dst);
    await _internal.fs.ensureSymlink(src, dst, type);

    return { type: `link-${type}`, src, dst };
  } catch (e) {
    if (e.code === "EPERM") {
      await _internal.fs.copy(src, dst, { overwrite: false });
      return { type: "copy", src, dst };
    }
    return Promise.reject(e);
  }
}

/**
 * build ssh command string which delivers file(s) entirely on one remote host via ln -sf or cp -r
 * srcName is glob-expanded inside srcRoot and each match is converted to an absolute path before
 * being handed to ln/cp, so the result is correct regardless of how deep dstRoot is relative to
 * srcRoot (a relative symlink target is resolved against the symlink's own directory, not srcRoot,
 * so a naive relative target breaks as soon as srcRoot and dstRoot differ in depth).
 * @param {object} recipe - deliver recipe which has srcRoot, srcName, dstRoot and dstName
 * @param {string} cmd - "ln -sf" or "cp -r "
 * @returns {string} - shell command to run via ssh.exec
 */
function _buildDeliverOnRemoteCmd(recipe, cmd) {
  const [srcRoot, dstRoot] = [remoteShell.place(recipe.srcRoot), remoteShell.place(recipe.dstRoot)];
  return "bash -O failglob -c " + remoteShell.word(`BASE="$PWD"; mkdir -p ${dstRoot} 2>/dev/null; cd ${srcRoot} || exit 1; ABS_LIST=(); for i in ${remoteShell.pattern(recipe.srcName)}; do ABS_LIST+=("$PWD/$i"); done; cd "$BASE" && cd ${dstRoot} || exit 1; RC=0; for a in "\${ABS_LIST[@]}"; do ${cmd} "$a" ${remoteShell.word(recipe.dstName)} || RC=1; done; exit $RC`);
}

/**
 * execut ln -s or cp -r command on remotehost to make shallow symlink
 * @param {object} recipe - deliver recipe which has src, dstination and more information
 * @returns {object} - result object
 */
async function deliverFilesOnRemote(recipe) {
  const logger = _internal.getLogger(recipe.projectRootDir);
  if (!recipe.onSameRemote) {
    logger.warn("deliverFilesOnRemote must be called with onSameRemote flag");
    return null;
  }
  if (recipe.dstName.endsWith("/")) {
    recipe.dstRoot = path.join(recipe.dstRoot, recipe.dstName);
    recipe.dstName = "./";
  }
  const ssh = _internal.getSsh(recipe.projectRootDir, recipe.srcRemotehostID);
  const cmd = recipe.forceCopy ? "cp -r " : "ln -sf";
  const sshCmd = _buildDeliverOnRemoteCmd(recipe, cmd);
  logger.debug("execute on remote", sshCmd);
  const rt = await ssh.exec(sshCmd, 0, logger.debug.bind(logger));
  if (rt !== 0) {
    logger.warn("deliver file on remote failed", rt);
    const err = new Error("deliver file on remote failed");
    err.rt = rt;
    return Promise.reject(err);
  }
  return { type: "copy", src: path.join(recipe.srcRoot, recipe.srcName), dst: path.join(recipe.dstRoot, recipe.dstName) };
}

/**
 * deliver file from remotehost to localhost
 * @param {object} recipe - deliver recipe which has src, dstination and more information
 * @returns {object} - result object
 */
async function deliverFilesFromRemote(recipe) {
  const logger = _internal.getLogger(recipe.projectRootDir);
  if (!recipe.remoteToLocal) {
    logger.warn("deliverFilesFromRemote must be called with remoteToLocal flag");
    return null;
  }
  const ssh = _internal.getSsh(recipe.projectRootDir, recipe.srcRemotehostID);

  within(recipe.dstRoot, path.join(recipe.dstRoot, recipe.dstName), "replace", true);
  await ssh.recv([remoteShell.pattern(`${recipe.srcRoot}/${recipe.srcName}`)], `${recipe.dstRoot}/${recipe.dstName}`, ["-vv", ...rsyncExcludeOptionOfWheelSystemFiles]);
  return { type: "copy", src: `${recipe.srcRoot}/${recipe.srcName}`, dst: `${recipe.dstRoot}/${recipe.dstName}` };
}

/**
 * deliver file from gfarm to the other component's dir
 * @param {object} recipe - deliver recipe which has src, dstination and more information
 * @returns {object} - result object
 */
async function deliverFilesFromHPCISS(recipe) {
  const withTar = recipe.fromHPCISStar;
  const ssh = _internal.getSsh(recipe.projectRootDir, recipe.srcRemotehostID);
  const hostinfo = getSshHostinfo(recipe.projectRootDir, recipe.srcRemotehostID);

  const prefix = hostinfo.path ? `-p ${remoteShell.place(hostinfo.path)}` : "";
  const { output, rt } = await ssh.execAndGetOutput(`mktemp -d ${prefix} WHEEL_TMP_XXXXXXXX`);
  if (rt !== 0) {
    throw new Error("create temporary directory on CSGW failed");
  }
  const remoteTempDir = output[0];

  const orgSrcRoot = recipe.srcRoot;
  if (withTar) {
    const extractTargetName = path.join(remoteTempDir, "WHEEL_EXTRACT_DIR");
    const target = recipe.srcRoot;
    await gfptarExtract(recipe.projectRootDir, recipe.srcRemotehostID, target, extractTargetName);
    recipe.srcRoot = extractTargetName;
  } else {
    await gfpcopy(recipe.projectRootDir, recipe.srcRemotehostID, recipe.srcRoot, remoteTempDir);
    recipe.srcRoot = path.join(remoteTempDir, path.basename(orgSrcRoot));
  }
  recipe.remoteToLocal = !recipe.onSameRemote;

  const result = recipe.onSameRemote ? await deliverFilesOnRemote(recipe) : await deliverFilesFromRemote(recipe);
  result.src = `${orgSrcRoot}/${recipe.srcName}`;
  _internal.getLogger(recipe.projectRootDir).debug(`remove remote temp dir ${remoteTempDir}`);
  await ssh.exec(`rm -fr ${remoteShell.place(remoteTempDir)}`);
  return result;
}

/**
 * deliver file from localhost to remotehost via shared storage
 * @param {object} recipe - deliver recipe which has src, dstination and more information
 * @returns {object} - result object
 */
async function deliverFilesLocalToRemoteShared(recipe) {
  const logger = _internal.getLogger(recipe.projectRootDir);
  if (!recipe.localToRemoteShared) {
    logger.warn("deliverFilesLocalToRemoteShared must be called with localToRemoteShared flag");
    return null;
  }
  if (recipe.dstName.endsWith("/")) {
    recipe.dstRoot = path.join(recipe.dstRoot, recipe.dstName);
    recipe.dstName = "./";
  }
  const ssh = _internal.getSsh(recipe.projectRootDir, recipe.dstRemotehostID);
  const cmd = recipe.forceCopy ? "cp -r " : "ln -sf";
  const sshCmd = _buildDeliverOnRemoteCmd(recipe, cmd);
  logger.debug("execute on remote (localhost to remote via shared storage)", sshCmd);
  const rt = await ssh.exec(sshCmd, 0, logger.debug.bind(logger));
  if (rt !== 0) {
    logger.warn("deliver file from localhost to remote via shared storage failed", rt);
    const err = new Error("deliver file from localhost to remote via shared storage failed");
    err.rt = rt;
    return Promise.reject(err);
  }
  return { type: "link-via-shared", src: path.join(recipe.srcRoot, recipe.srcName), dst: path.join(recipe.dstRoot, recipe.dstName) };
}

/**
 * deliver file from remotehost to localhost via shared storage
 * @param {object} recipe - deliver recipe which has src, dstination and more information
 * @returns {object} - result object
 */
async function deliverFilesRemoteToLocalShared(recipe) {
  const logger = _internal.getLogger(recipe.projectRootDir);
  if (!recipe.remoteToLocalShared) {
    logger.warn("deliverFilesRemoteToLocalShared must be called with remoteToLocalShared flag");
    return null;
  }
  const srcPath = path.join(recipe.srcRoot, recipe.srcName);
  const dstPath = path.join(recipe.dstRoot, recipe.dstName);
  logger.debug("create symlink on localhost (remote to localhost via shared storage)", srcPath, "->", dstPath);
  within(recipe.dstRoot, dstPath, "replace");
  return deliverFile(srcPath, dstPath, recipe.forceCopy);
}

/**
 * deliver file directly between different remote hosts using SSH agent forwarding
 * @param {object} recipe - deliver recipe which has src, destination and more information
 * @returns {object} - result object
 */
async function deliverFilesBetweenRemotes(recipe) {
  const logger = _internal.getLogger(recipe.projectRootDir);
  if (!recipe.betweenRemotes) {
    logger.warn("deliverFilesBetweenRemotes must be called with betweenRemotes flag");
    return null;
  }
  const srcSsh = loginOfPerson(_internal.getSsh(recipe.projectRootDir, recipe.srcRemotehostID));
  const dstHostinfo = _internal.getSshHostinfo(recipe.projectRootDir, recipe.dstRemotehostID);

  logger.debug("direct remote to remote copy from", recipe.srcRemotehostID, "to", recipe.dstRemotehostID);

  const rt = await srcSsh.remoteToRemoteCopy(
    [remoteShell.plainPlace(`${recipe.srcRoot}/${recipe.srcName}`, "The file", { wildcards: true })],
    dstHostinfo,
    remoteShell.plainPlace(`${recipe.dstRoot}/${recipe.dstName}`, "The file"),
    ["-vv", ...rsyncExcludeOptionOfWheelSystemFiles]
  );
  if (rt !== 0) {
    const err = new Error(`direct remote to remote copy failed with exit code ${rt}`);
    err.rt = rt;
    return Promise.reject(err);
  }

  return { type: "direct-remote-copy", src: `${recipe.srcRoot}/${recipe.srcName}`, dst: `${recipe.dstRoot}/${recipe.dstName}` };
}

/**
 * check if a path is under another path
 * @param {string} child - absolute path
 * @param {string} parent - absolute path
 * @returns {boolean} - true if child is under parent
 */
function isUnder(child, parent) {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * split local deliveries so that no file is delivered through a link to a directory of another component
 * a directory which is delivered while another delivery goes under it is made as a real directory,
 * and each entry of the source directory is delivered into it instead of the directory itself
 * @param {{src: string, dst: string}[]} deliveries - deliveries with absolute src and dst paths; other properties are kept
 * @param {string[]} ignoreNames - entry names in a split directory which are not delivered
 * @returns {Promise<{dirs: string[], deliveries: object[]}>} - directories to make (parents first) and deliveries to run
 */
async function splitNestedDeliveries(deliveries, ignoreNames = []) {
  const dirs = new Set();
  let current = deliveries;
  let expanded = true;
  while (expanded) {
    expanded = false;
    const next = [];
    for (const e of current) {
      const nested = current.some((f)=>{
        return f !== e && isUnder(f.dst, e.dst);
      });
      const stats = nested
        ? await _internal.fs.stat(e.src).catch(()=>{
            return null;
          })
        : null;
      if (!stats || !stats.isDirectory()) {
        next.push(e);
        continue;
      }

      expanded = true;
      dirs.add(e.dst);

      for (const name of await _internal.fs.readdir(e.src)) {
        if (ignoreNames.includes(name)) {
          continue;
        }
        next.push({ ...e, src: path.join(e.src, name), dst: path.join(e.dst, name) });
      }
    }
    current = next;
  }
  const sortedDirs = Array.from(dirs).sort((a, b)=>{
    return a.length - b.length;
  });
  return { dirs: sortedDirs, deliveries: current };
}

/**
 * make a real directory in place of a link or a file left by an earlier delivery
 * @param {string} dir - absolute path of the directory
 */
async function makeRealDir(dir) {
  const stats = await _internal.fs.lstat(dir).catch(()=>{
    return null;
  });
  if (stats && !stats.isDirectory()) {
    await _internal.fs.remove(dir);
  }
  await _internal.fs.ensureDir(dir);
}

export {
  deliverFile,
  splitNestedDeliveries,
  makeRealDir,
  deliverFilesOnRemote,
  deliverFilesFromRemote,
  deliverFilesFromHPCISS,
  deliverFilesLocalToRemoteShared,
  deliverFilesRemoteToLocalShared,
  deliverFilesBetweenRemotes,
  _internal
};
