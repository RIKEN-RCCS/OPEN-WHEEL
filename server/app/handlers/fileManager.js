/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import * as remoteShell from "../mcp/collab_core/remoteShell.js";
import { prepareLocalUpload } from "../mcp/localUpload.js";
import { askLocalUploadConflict } from "../mcp/uploadConflict.js";
import path from "path";
import { asFileRequest } from "../agent_relay/ownConnection.js";
import fs from "fs-extra";
import * as glob from "glob";
import { minimatch } from "minimatch";
import klaw from "klaw";

import isPathInside from "is-path-inside";
import { gitAdd, gitRm, gitLFSTrack, gitLFSUntrack, isLFS } from "../core/gitOperator2.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { convertPathSep } from "../core/pathUtils.js";
import { getUnusedPath } from "../core/fileUtils.js";
import { deliverFile } from "../core/deliverFile.js";
import { escapeRegExp } from "../lib/utility.js";
import fileBrowser from "../core/fileBrowser.js";
import { getLogger, notifyUser } from "../logSettings.js";
import { gitLFSSize, projectJsonFilename, componentJsonFilename, rootDir, remoteHost, logFilename } from "../db/db.js";
import { baseURL } from "../core/global.js";
import { emitAll } from "./commUtils.js";
import { getTempd, createTempd } from "../core/tempd.js";
import { getSsh } from "../core/sshManager.js";
import { zip } from "zip-a-folder";

const oldProjectJsonFilename = "swf.prj.json";
const noDotFiles = /^[^.].*$/;
const allFiles = /.*/;
const exceptSystemFiles = new RegExp(`^(?!^.*(${escapeRegExp(projectJsonFilename)}|${escapeRegExp(componentJsonFilename)}|.git.*)$).*$`);
const projectJsonFileOnly = new RegExp(`^.*(?:${escapeRegExp(projectJsonFilename)}|${escapeRegExp(oldProjectJsonFilename)})$`);

/**
 * getFileList event handler
 * @param {string} projectRootDir - project's root path
 * @param {object} msg - option parameters
 * @param {string} msg.path - directory path to be read
 * @param {string} msg.mode - mode flag. it must be one of dir, dirWithProjectJson, underComponent, SND
 * @param {Function} cb - call back function
 */
export async function onGetFileList(projectRootDir, msg, cb) {
  const target = msg.path ? path.normalize(convertPathSep(msg.path)) : rootDir;
  const request = target;

  const sendFilename = msg.mode !== "dir";
  const SND = msg.mode === "underComponent"; //send serial numberd content as SND or not
  const allFilter = msg.mode === "dir" || msg.mode === "dirWithProjectJson" ? noDotFiles : allFiles;
  const withParentDir = msg.withParentDir;
  const withCurrentDir = msg.withCurrentDir;
  const filterTable = {
    dirWithProjectJson: projectJsonFileOnly,
    underComponent: exceptSystemFiles,
    sourceComponent: exceptSystemFiles,
    SND: exceptSystemFiles,
    files: exceptSystemFiles
  };
  const fileFilter = filterTable[msg.mode] || null;
  try {
    const result = await fileBrowser(target, {
      request,
      sendFilename,
      SND,
      filter: {
        all: allFilter,
        file: fileFilter,
        dir: null
      },
      withParentDir,
      withCurrentDir
    });
    cb(result);
  } catch (e) {
    getLogger(projectRootDir).error(projectRootDir, "error occurred during reading directory", e);
    cb(null);
  }
};

/**
 * get each content of SND containts
 * @param {string} projectRootDir - project's root path
 * @param {string} requestDir - requested item's parent dir
 * @param {string} pattern - requested item name
 * @param {boolean} isDir - requset directory or not
 * @param {Function} cb - call back function
 */
export async function onGetSNDContents(projectRootDir, requestDir, pattern, isDir, cb) {
  const modifiedRequestDir = path.normalize(convertPathSep(requestDir));
  getLogger(projectRootDir).debug(projectRootDir, "getSNDContents in", modifiedRequestDir);

  try {
    const result = await fileBrowser(modifiedRequestDir, {
      request: requestDir,
      SND: false,
      sendDirname: isDir,
      sendFilename: !isDir,
      filter: {
        all: minimatch.makeRe(pattern),
        file: exceptSystemFiles,
        dir: null
      }
    });
    cb(result);
  } catch (e) {
    getLogger(projectRootDir).error(requestDir, "read failed", e);
    cb(null);
  }
};

/**
 * create new empty file
 * @param {string} projectRootDir - project's root path
 * @param {string} argFilename - filename
 * @param {Function} cb - call back function
 */
export async function onCreateNewFile(projectRootDir, argFilename, cb) {
  const filename = convertPathSep(argFilename);
  try {
    await fs.writeFile(filename, "");
    if (isPathInside(filename, projectRootDir)) {
      await gitAdd(projectRootDir, filename);
    }
  } catch (e) {
    notifyUser(projectRootDir, "create new file failed", e);
    cb(null);
    return;
  }
  cb({ filename, parent: path.dirname(filename) });
}

/**
 * create new directory and add .gitkeep file to the directory
 * @param {string} projectRootDir - project's root path
 * @param {string} argDirname - directory name
 * @param {Function} cb - call back function
 */
export async function onCreateNewDir(projectRootDir, argDirname, cb) {
  const dirname = convertPathSep(argDirname);
  try {
    await fs.mkdir(dirname);
    if (isPathInside(dirname, projectRootDir)) {
      await fs.writeFile(path.resolve(dirname, ".gitkeep"), "");
      await gitAdd(projectRootDir, path.resolve(dirname, ".gitkeep"));
    }
  } catch (e) {
    notifyUser(projectRootDir, "create new directory failed", e);
    cb(null);
    return;
  }
  cb({ dirname, parent: path.dirname(dirname) });
}

/**
 * remove file or directory
 * @param {string} projectRootDir - project's root path
 * @param {string} target - file or directory name to be removed
 * @param {Function} cb - call back function
 */
export async function onRemoveFile(projectRootDir, target, cb) {
  try {
    if (isPathInside(target, projectRootDir)) {
      await gitRm(projectRootDir, target);
    }
    await fs.remove(target);
  } catch (err) {
    getLogger(projectRootDir).warn(`removeFile failed: ${err}`);
    cb(false);
    return;
  }
  cb(true);
}

/**
 * rename file or directory
 * @param {string} projectRootDir - project's root path
 * @param {string} parentDir - directory path of target file or directory
 * @param {string} argOldName - directory or file name to be renamed
 * @param {string} argNewName - new name
 * @param {Function} cb - call back function
 */
export async function onRenameFile(projectRootDir, parentDir, argOldName, argNewName, cb) {
  const oldName = path.resolve(parentDir, argOldName);
  const newName = path.resolve(parentDir, argNewName);
  if (oldName === newName) {
    getLogger(projectRootDir).warn("rename to same file or directory name requested");
    cb(false);
    return;
  }
  if (await fs.pathExists(newName)) {
    notifyUser(projectRootDir, newName, "is already exists");
    cb(false);
    return;
  }
  try {
    if (isPathInside(oldName, projectRootDir)) {
      await gitRm(projectRootDir, oldName);
      const stats = await fs.stat(oldName);
      if (stats.isFile() && await isLFS(projectRootDir, oldName)) {
        await gitLFSUntrack(projectRootDir, oldName);
        await gitLFSTrack(projectRootDir, newName);
      } else {
        for await (const file of klaw(oldName)) {
          if (file.stats.isFile() && await isLFS(projectRootDir, file.path)) {
            await gitLFSUntrack(projectRootDir, file.path);
            const newAbsFilename = file.path.replace(oldName, newName);
            await gitLFSTrack(projectRootDir, newAbsFilename);
          }
        }
      }
    }
    await fs.move(oldName, newName);
    if (isPathInside(newName, projectRootDir)) {
      await gitAdd(projectRootDir, newName);
    }
  } catch (e) {
    const err = typeof e === "string" ? new Error(e) : e;
    err.path = parentDir;
    err.oldName = oldName;
    err.newName = newName;
    notifyUser(projectRootDir, "rename failed", err);
    cb(false);
    return;
  }
  cb(true);
}

/**
 * git add or remove and commit files
 * @param {string} projectRootDir - project's root path
 * @param {object[]} files - array of files to commit
 * @param {Function} cb - call back function
 *
 * each object in files array should have name and status property
 * status prop should be one of "new", "modified", "deleted", or "renamed"
 */
export async function onCommitFiles(projectRootDir, files, cb) {
  getLogger(projectRootDir).trace("save files", files
    .map((file)=>{ return file.name; })
  );

  try {
    const filenames = files.map((file)=>{
      return file.name;
    });
    await promisify(execFile)("git", ["--literal-pathspecs", "commit", "-m", "save project", "--", ...filenames],
      { cwd: projectRootDir });
  } catch (err) {
    notifyUser(projectRootDir, "commit files failed", err);
    cb(false);
    return;
  }
  cb(true);
}

/**
 * handler function which will be called when upload file is saved
 * @param {object} event - event object from socket-io-fileupload
 * @param {object} socket - socket.io socket for the uploading client
 */
export async function onUploadFileSaved(event, socket) {
  const projectRootDir = event.file.meta.projectRootDir;
  if (!event.file.success) {
    notifyUser(projectRootDir, "file upload failed", event.file.name);
    return;
  }
  const uploadDir = path.resolve(projectRootDir, event.file.meta.currentDir);
  const uploadClient = event.file.meta.clientID;
  const destPath = path.resolve(uploadDir, event.file.meta.orgName);
  const place = isPathInside(destPath, projectRootDir)
    ? await prepareLocalUpload(projectRootDir, event.file, socket)
    : (install)=>{ return install(()=>{}); };
  if (!place) return;

  //If overwrite not explicitly requested, check whether destination already exists
  if (event.file.meta.overwrite !== true && await fs.pathExists(destPath)) {
    const local = isPathInside(destPath, projectRootDir);
    const choice = local
      ? await askLocalUploadConflict(socket, event.file)
      : await new Promise((resolve)=>{
          const uploadId = event.file.id;
          let timeoutId = null;
          const handler = (response)=>{
            if (response.uploadId === uploadId) {
              clearTimeout(timeoutId);
              socket.off("resolveUploadConflict", handler);
              resolve(response.choice);
            }
          };
          timeoutId = setTimeout(()=>{
            socket.off("resolveUploadConflict", handler);
            resolve("rename");
          }, 60000);
          socket.on("resolveUploadConflict", handler);
          socket.emit("uploadConflict", { filename: event.file.meta.orgName, uploadId });
        });

    if (local && choice === null) {
      await fs.remove(event.file.pathName);
      getLogger(projectRootDir).info("upload cancelled before a conflict decision");
      return;
    }
    if (choice === "skip") {
      await fs.remove(event.file.pathName);
      getLogger(projectRootDir).info(`upload skipped (user chose skip): ${destPath}`);
      return;
    }
    event.file.meta.overwrite = choice === "overwrite";
  }

  const absFilename = await place(async (placed)=>{
    const absFilename = event.file.meta.overwrite
      ? destPath
      : await getUnusedPath(uploadDir, event.file.meta.orgName);
    if (event.file.meta.overwrite) {
      await fs.remove(absFilename);
    }
    await fs.move(event.file.pathName, absFilename);
    placed();
    const fileSizeMB = parseInt(event.file.size / 1024 / 1024, 10);
    getLogger(projectRootDir).info(`upload completed ${absFilename} [${fileSizeMB > 1 ? `${fileSizeMB} MB` : `${event.file.size} Byte`}]`);
    if (event.file.meta.skipGit || !isPathInside(absFilename, projectRootDir)) {
      getLogger(projectRootDir).debug("git add skipped", event.file.name);
    } else {
      if (fileSizeMB > gitLFSSize) {
        await gitLFSTrack(projectRootDir, absFilename);
      }
      await gitAdd(projectRootDir, absFilename);
    }
    return absFilename;
  });
  if (!absFilename) return;
  if (event.file.meta.remotehost && event.file.meta.remoteUploadPath) {
    getLogger(projectRootDir).debug(`upload ${absFilename} to ${event.file.meta.remotehost}`);
    const id = remoteHost.getID("name", event.file.meta.remotehost);
    const ssh = await asFileRequest(socket, projectRootDir, ()=>{
      return getSsh(projectRootDir, id);
    });
    await ssh.send([absFilename], remoteShell.plainPlace(event.file.meta.remoteUploadPath, "The folder for the upload"), ["--remove-source-files"]);
  }
  const result = await fileBrowser(path.dirname(absFilename), {
    request: path.dirname(absFilename),
    sendFilename: true,
    SND: true,
    filter: {
      all: noDotFiles,
      file: exceptSystemFiles,
      dir: null
    },
    withParentDir: false
  });
  emitAll(uploadClient, "fileList", result);
};

/**
 * download file or directory
 * @param {string} projectRootDir - project's root path
 * @param {string} target - file or directory name to be downloaded
 * @param {Function} cb - call back function
 */
export async function onDownload(projectRootDir, target, cb) {
  const { dir, root: downloadRootDir } = await createTempd(projectRootDir, "download");
  const tmpDir = await fs.mkdtemp(`${dir}/`);

  let downloadZip = false;
  let targetBasename = "";
  if (glob.hasMagic(target)) {
    targetBasename = "multifile";
    await zip(target, `${path.join(tmpDir, targetBasename)}.zip`);
    downloadZip = true;
  } else {
    const stats = await fs.stat(target);
    targetBasename = path.basename(target);
    if (stats.isDirectory()) {
      await zip(target, `${path.join(tmpDir, targetBasename)}.zip`);
      downloadZip = true;
    } else {
      await deliverFile(target, `${tmpDir}/${targetBasename}`);
    }
  }

  const ext = downloadZip ? ".zip" : "";
  const url = `${baseURL.replace(/\/$/, "")}/${path.join(path.relative(downloadRootDir, tmpDir), targetBasename)}${ext}`;
  getLogger(projectRootDir).debug("Download url is ready", url);
  cb(url);
};

/**
 * remove file which have been prepared for download
 * @param {string} projectRootDir - project's root path
 * @param {string} URL - download file's URL
 * @param {Function} cb - call back function
 */
export async function onRemoveDownloadFile(projectRootDir, URL, cb) {
  const dir = await getTempd(projectRootDir, "download");
  const target = path.join(dir, path.basename(path.dirname(URL)));
  getLogger(projectRootDir).debug(`remove ${target}`);
  await fs.remove(target);
  cb(true);
};

/**
 * collect all log files including rotated ones
 * @param {string} baseLogPath - base log file path
 * @returns {Promise<string[]>} - array of log file paths
 */
async function collectLogFiles(baseLogPath) {
  const logFiles = [];
  const baseDir = path.dirname(baseLogPath);
  const baseName = path.basename(baseLogPath);

  try {
    if (await fs.pathExists(baseLogPath)) {
      logFiles.push(baseLogPath);
    }

    const files = await fs.readdir(baseDir);
    const rotatedPattern = new RegExp(`^${escapeRegExp(baseName)}\\.(\\d+)(\\.gz)?$`);

    for (const file of files) {
      if (rotatedPattern.test(file)) {
        logFiles.push(path.join(baseDir, file));
      }
    }
  } catch {
    //directory or files may not exist, return what we have
  }

  return logFiles;
}

/**
 * download full log archive (system log + project log)
 * @param {string} projectRootDir - project's root path
 * @param {Function} cb - call back function
 */
export async function onDownloadFullLog(projectRootDir, cb) {
  try {
    const { dir, root: downloadRootDir } = await createTempd(projectRootDir, "download");
    const tmpDir = await fs.mkdtemp(`${dir}/`);
    const timestamp = new Date().toISOString()
      .replace(/:/g, "-")
      .replace(/\..+/, "");
    const archiveName = `debug-logs-${timestamp}`;
    const archiveDir = path.join(tmpDir, archiveName);

    await fs.mkdir(archiveDir);

    //collect system log files
    const systemLogDir = path.join(archiveDir, "system");
    await fs.mkdir(systemLogDir);
    const systemLogFiles = await collectLogFiles(logFilename);
    getLogger(projectRootDir).debug(`Found ${systemLogFiles.length} system log files`);

    for (const logFile of systemLogFiles) {
      const destPath = path.join(systemLogDir, path.basename(logFile));
      await fs.copy(logFile, destPath);
    }

    //collect project log files
    const projectLogPath = path.join(projectRootDir, path.basename(logFilename));
    const projectLogDir = path.join(archiveDir, "project");
    await fs.mkdir(projectLogDir);
    const projectLogFiles = await collectLogFiles(projectLogPath);
    getLogger(projectRootDir).debug(`Found ${projectLogFiles.length} project log files`);

    for (const logFile of projectLogFiles) {
      const destPath = path.join(projectLogDir, path.basename(logFile));
      await fs.copy(logFile, destPath);
    }

    //create zip archive
    const zipPath = path.join(tmpDir, `${archiveName}.zip`);
    await zip(archiveDir, zipPath);

    //remove temporary directory
    await fs.remove(archiveDir);

    const url = `${baseURL.replace(/\/$/, "")}/${path.join(path.relative(downloadRootDir, tmpDir), archiveName)}.zip`;
    getLogger(projectRootDir).info("Debug log archive is ready for download", url);
    cb(url);
  } catch (e) {
    notifyUser(projectRootDir, "Failed to create debug log archive", e);
    cb(null);
  }
};
