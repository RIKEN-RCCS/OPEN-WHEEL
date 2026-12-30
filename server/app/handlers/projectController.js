/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { inTurn, resetInTurn } from "../mcp/inTurn.js";
import { flushEditorSavesFirst } from "../mcp/personWork.js";
import { rememberCaller, resetProject, setAside } from "../mcp/personWork.js";
import { bumpRevision, getRevision, markSaved } from "../mcp/revision.js";
import { endRun } from "../mcp/editable.js";
import { requireGfarmAgent } from "../mcp/keyLogin.js";
//the JWT passphrase is not kept
import path from "path";
import EventEmitter from "events";
import axios from "axios";
import { glob } from "glob";
import fs from "fs-extra";
import SBS from "simple-batch-system";
import { getLogger, notifyUser } from "../logSettings.js";
import { filesJsonFilename, remoteHost, componentJsonFilename, projectJsonFilename } from "../db/db.js";
import { deliverFile } from "../core/deliverFile.js";
import { within } from "../mcp/collab_core/runPlaces.js";
import { noteRunStart } from "../mcp/runFiles.js";
import { unsavedForAgent } from "../mcp/personWork.js";
import { componentDirs } from "../mcp/places.js";
import { finishUndo } from "../mcp/collab_core/fileUndo.js";
import { getSio } from "../core/global.js";
import { sourceInput } from "../mcp/sourceInput.js";
import { gitAdd, gitCommit, gitResetHEAD, gitClean, gitPromise, getUnsavedFiles } from "../core/gitOperator2.js";
import { getComponentDir } from "../core/componentJsonIO.js";
import { getHosts } from "../core/componentHostOperations.js";
import { getSourceComponents } from "../core/componentOperations.js";
import { setComponentStateR } from "../core/componentState.js";
import { checkRemoteStoragePathWritePermission } from "../core/checkRemoteStoragePathWritePermission.js";
import { getProjectJson, getProjectState, setProjectState, updateProjectDescription, updateProjectROStatus } from "../core/projectJsonFileOperator.js";
import { createSsh, removeSsh, askPassword } from "../core/sshManager.js";
import { useRunKey } from "../agent_relay/runKeys.js";
import { removeAllJWTServerPassphrase } from "../core/jwtServerPassphraseManager.js";
import { runProject, cleanProject, stopProject, releaseRuntimeResources } from "../core/projectController.js";
import { resumeHoldingJobs } from "../core/holdingJobs.js";
import { runDeferredCleanups, getDeferredCleanupRemotehostIDs } from "../core/transferrer.js";
import { isValidOutputFilename } from "../lib/utility.js";
import { checkWritePermissions, eventEmitters } from "../core/global.js";
import { sendWorkflow, sendProjectJson, sendTaskStateList, sendResultsFileDir, sendComponentTree } from "./senders.js";
import { emitAll, emitWithPromise } from "./commUtils.js";
import { removeTempd, getTempd } from "../core/tempd.js";
import { validateComponents } from "../core/validateComponents.js";
import { stopProjectEdits, startProjectEdits, clearProjectEdits } from "./workflowEditor.js";
import { flushPendingSaves } from "./rapid.js";
import { writeJsonWrapper } from "../lib/utility.js";
import { checkJWTAgent, startJWTAgent } from "../core/gfarmOperator.js";
import allowedOperations from "../../../common/allowedOperations.js";
import { preparations } from "../mcp/collab_core/waitForRun.js";

const _internal = {
  projectOperationQueues: new Map(),
  onRunProject,
  onContinueProject,
  onStopProject,
  onCleanProject,
  onRevertProject,
  onSaveProject,
  sendWorkflow,
  sendTaskStateList,
  sendProjectJson,
  sendComponentTree,
  eventEmitters,
  gitResetHEAD,
  setProjectState,
  selectRunHandler,
  unlockIfFinished,
  rootDispatchers: new Map(),
  remoteHost,
  createSsh,
  removeSsh,
  runDeferredCleanups,
  getDeferredCleanupRemotehostIDs,
  resumeHoldingJobs
};

async function updateProjectState(projectRootDir, state, force) {
  const projectJson = await _internal.setProjectState(projectRootDir, state, force);
  if (projectJson) {
    await emitAll(projectRootDir, "projectState", projectJson.state);
  }
}

/**
 * pick which handler should service a "runProject" operation: a fresh start
 * (project state "not-started") always uses onRunProject, anything else
 * (stopped/failed/unknown) resumes via onContinueProject instead
 * @param {string} projectState - project's current state
 * @returns {Function} - onRunProject or onContinueProject
 */
function selectRunHandler(projectState) {
  return projectState === "not-started" ? _internal.onRunProject : _internal.onContinueProject;
}

/**
 * unlock a project for editing only if the run just completed fully successfully -
 * a "failed"/"unknown" outcome (including a task stuck at "stage-out") stays locked
 * until the user explicitly force-edits it
 * @param {string} projectRootDir - project's root path
 * @returns {Promise<void>}
 */
async function unlockIfFinished(projectRootDir) {
  const finalState = await getProjectState(projectRootDir);
  if (finalState === "finished") {
    await updateProjectROStatus(projectRootDir, false);
  }
}
async function askUnsavedFiles(clientID, projectRootDir, targetDir) {
  const logger = getLogger(projectRootDir);
  const unsavedFiles = unsavedForAgent(clientID, projectRootDir) ?? await getUnsavedFiles(projectRootDir, targetDir);
  const filterdUnsavedFiles = unsavedFiles.filter((e)=>{
    const baseName = path.basename(e.name);
    return !(baseName === componentJsonFilename || baseName === projectJsonFilename);
  });
  if (filterdUnsavedFiles.length === 0) {
    return;
  }
  const reply = await emitWithPromise(emitAll.bind(null, clientID), "unsavedFiles", filterdUnsavedFiles);
  const mode = Array.isArray(reply) ? reply[0] : reply;
  if (mode === "commit") {
    const { commitSelection } = await import("../mcp/fileManagerEdit.js");
    if (!await commitSelection(projectRootDir, filterdUnsavedFiles)) throw new Error("canceled by user");
    return askUnsavedFiles(clientID, projectRootDir, targetDir);
  }
  if (mode !== "discard" && mode !== "update") {
    throw (new Error("canceled by user"));
  } else if (mode === "discard") {
    logger.info("discard unsaved files");
    logger.debug("discard unsaved files", filterdUnsavedFiles.map((unsaved)=>{
      return unsaved.name;
    }));
  } else if (mode === "update") {
    const { waitForFileEdits } = await import("../mcp/fileManagerEdit.js");
    await waitForFileEdits(projectRootDir);
    return askUnsavedFiles(clientID, projectRootDir, targetDir);
  }
}
async function getSourceCandidates(projectRootDir, ID) {
  const componentDir = await getComponentDir(projectRootDir, ID);
  return glob("*", { cwd: path.join(projectRootDir, componentDir), ignore: componentJsonFilename });
}
async function askSourceFilename(clientID, ID, name, description, candidates) {
  return new Promise((resolve, reject)=>{
    emitAll(clientID, "askSourceFilename", ID, name, description, candidates, (filename)=>{
      if (isValidOutputFilename(filename)) {
        resolve(filename);
      } else if (filename === null) {
        reject(new Error(`source file selection for ${name} canceled`));
      } else {
        reject(new Error(`invalid filename: ${filename}`));
      }
    });
  });
}
async function askUploadSourceFile(clientID, ID, name, description) {
  return new Promise((resolve, reject)=>{
    emitAll(clientID, "askUploadSourceFile", ID, name, description, (filename)=>{
      if (filename === null) {
        reject(new Error(`source file upload for ${name} canceled`));
      } else {
        resolve(filename);
      }
    });
  });
}

/**
 * ask user what file to be used
 */
async function getSourceFilename(projectRootDir, component, clientID) {
  if (component.uploadOnDemand) {
    if (clientID.startsWith("mcp:")) return askUploadSourceFile(clientID, component.ID, component.name, component.description);
    const socket = getSio()?.sockets.sockets.get(clientID);
    if (!socket) throw Error("Upload client disconnected");
    return sourceInput.ask(socket, projectRootDir, component);
  }
  const filelist = await getSourceCandidates(projectRootDir, component.ID);
  getLogger(projectRootDir).trace("sourceFile: candidates=", filelist);
  if (component.outputFiles && component.outputFiles[0] && component.outputFiles[0].name) {
    const rt = filelist.find((e)=>{
      return e === component.outputFiles[0].name;
    });
    if (rt) {
      getLogger(projectRootDir).info(`sourceFile: ${rt} is used as outputFile.`);
      return rt;
    }
    getLogger(projectRootDir).info(`sourceFile: outputFile was set to ${component.outputFiles[0].name} but it was not found.`);
  }
  if (filelist.length === 1) {
    getLogger(projectRootDir).debug(`sourceFile: ${filelist[0]} is the only candidate. use it as outputFile`);
    return (filelist[0]);
  }
  return askSourceFilename(clientID, component.ID, component.name, component.description, filelist);
}

async function makeOIDCAuth(clientID, remotehostID) {
  return new Promise((resolve)=>{
    emitAll(clientID, "requestOIDCAuth", remotehostID, ()=>{
      //一回目はここで証明書の確認とかをユーザがやっている間にresolveされてしまって
      //access tokenを取得する前にrunProjectが呼ばれてfailする
      console.log("DEBUG: requestOIDCAuth done");
      resolve();
    });
  });
}

import { descriptionVersion } from "../mcp/homeEdits.js";
export async function onGetProjectJson(projectRootDir, ack) {
  let snapshot;
  try {
    const metadata = descriptionVersion(projectRootDir);
    const projectJson = await getProjectJson(projectRootDir);
    snapshot = { ...metadata, description: projectJson.description };
    emitAll(projectRootDir, "projectJson", projectJson);
    const resultDir = await getTempd(projectRootDir, "viewer");
    const filename = path.resolve(resultDir, filesJsonFilename);
    if (await fs.pathExists(filename)) {
      sendResultsFileDir(projectRootDir, resultDir);
    }
  } catch (e) {
    getLogger(projectRootDir).warn("getProjectJson failed", e);
    return ack(false);
  }
  return ack(true, snapshot);
}
export async function onGetWorkflow(clientID, projectRootDir, componentID, ack) {
  const requestedComponentDir = await getComponentDir(projectRootDir, componentID);
  return _internal.sendWorkflow(ack, projectRootDir, requestedComponentDir, clientID);
}
import { editFromHome } from "../mcp/homeEdits.js";
export async function onUpdateProjectDescription(projectRootDir, description, snapshot, ack) {
  if (typeof snapshot === "function") {
    ack = snapshot;
    snapshot = undefined;
  }
  try {
    await editFromHome(projectRootDir, undefined, "updateProjectDescription",
      ()=>{ return updateProjectDescription(projectRootDir, description); }, snapshot);
  } catch {
    return ack(false);
  }
  return onGetProjectJson(projectRootDir, ack);
}
export async function onUpdateProjectROStatus(projectRootDir, isRO, ack) {
  await inTurn(projectRootDir, ()=>{
    return updateProjectROStatus(projectRootDir, isRO);
  });
  onGetProjectJson(projectRootDir, ack);
}

/**
 * validate components, commit current state, and prepare for editing to resume
 * shared by onRunProject (fresh start) and onContinueProject (resume)
 * @param {string} projectRootDir - project's root path
 * @param {Function} ack - socket.io ack callback
 * @param {string} commitMessage - git commit message for this run's starting checkpoint
 * @returns {Promise<boolean>} - true if validation succeeded and it is safe to proceed
 */
import { markStarting, publishPreparing } from "../mcp/editable.js";

async function runValidationPhase(projectRootDir, ack, commitMessage) {
  try {
    await stopProjectEdits(projectRootDir);
    await componentDirs(projectRootDir);
    const report = await validateComponents(projectRootDir);
    const nonIgnoreableErrors = report.filter((entry)=>{
      return entry.errors.some((e)=>{
        return !e.ignoreable;
      });
    });
    if (nonIgnoreableErrors.length > 0) {
      getLogger(projectRootDir).error("invalid component found:");
      ack(nonIgnoreableErrors);
      return false;
    }
    await gitCommit(projectRootDir, commitMessage);
    markStarting(projectRootDir);
    await noteRunStart(projectRootDir);
    return true;
  } catch (err) {
    notifyUser(projectRootDir, "fatal error occurred while validation phase:", err);
    ack(err);
    return false;
  } finally {
    startProjectEdits(projectRootDir);
  }
}

/**
 * resolve source files, prepare remote host connections, and run the workflow
 * shared by onRunProject (fresh start) and onContinueProject (resume) -
 * it does not need to know or care which case it was invoked from
 * @param {string} clientID - client's socket.io ID
 * @param {string} projectRootDir - project's root path
 * @param {Function} ack - socket.io ack callback
 * @returns {Promise<boolean|undefined>} - false if preparation failed before the run could start
 */
async function runDispatcher(clientID, projectRootDir, ack) {
  const logger = getLogger(projectRootDir);
  //interactive phase
  try {
    await publishPreparing(projectRootDir, ()=>{
      return updateProjectState(projectRootDir, "preparing");
    });

    //resolve source files
    const sourceComponents = await getSourceComponents(projectRootDir);
    for (const component of sourceComponents) {
      if (component.disable) {
        getLogger(projectRootDir).debug(`disabled component: ${component.name}(${component.ID})`);
        continue;
      }
      //ask to user if needed
      const filename = await getSourceFilename(projectRootDir, component, clientID);
      const componentDir = await getComponentDir(projectRootDir, component.ID);
      const outputFilenames = component.outputFiles.map((e)=>{
        return e.name;
      });
      getLogger(projectRootDir).trace("sourceFile:", filename, "will be used as", outputFilenames);

      await Promise.all(
        outputFilenames.map((outputFile)=>{
          if (filename !== outputFile) {
            const sourceDir = path.resolve(projectRootDir, componentDir);
            return deliverFile(within(sourceDir, path.resolve(sourceDir, filename), "read"), within(sourceDir, path.resolve(sourceDir, outputFile), "replace"));
          }
          return Promise.resolve(true);
        })
      );
    }

    //create remotehost connection
    const hosts = await getHosts(projectRootDir, null);

    for (const host of hosts) {
      const id = remoteHost.getID("name", host.hostname);
      const hostinfo = remoteHost.get(id);
      if (!hostinfo) {
        throw new Error(`illegal remote host specified ${hostinfo.name}`);
      }
      if (hostinfo.type === "aws") {
        throw new Error(`aws type remotehost is no longer supported ${hostinfo.name}`);
      }
      getLogger(projectRootDir).debug(`make ssh connection to ${hostinfo.name}`);
      const ssh = await createSsh(projectRootDir, hostinfo.name, hostinfo, clientID, host.isStorage);
      await useRunKey(projectRootDir, hostinfo, ssh);
      if (hostinfo.useWebAPI) {
        getLogger(projectRootDir).debug(`start OIDC authorization for ${hostinfo.name}`);
        await makeOIDCAuth(clientID, id);
      }
      if (hostinfo.useGfarm && host.isGfarm) {
        if (await checkJWTAgent(projectRootDir, hostinfo.id)) {
          getLogger(projectRootDir).debug(`jwt-agent is already running on ${hostinfo.name}`);
        } else {
          requireGfarmAgent(hostinfo);
          getLogger(projectRootDir).debug(`get jwt-server passphrase for ${hostinfo.name}`);
          const phGfarm = await askPassword(clientID, hostinfo.name, "passphrase", hostinfo.JWTServerURL);
          getLogger(projectRootDir).debug(`start jwt-agent on ${hostinfo.name}`);
          await startJWTAgent(projectRootDir, hostinfo.id, phGfarm);
          const result = await checkJWTAgent(projectRootDir, hostinfo.id);
          if (!result) {
            const err = new Error(`start jwt-agent failed on ${hostinfo.name}`);
            err.hostinfo = hostinfo;
            throw err;
          }
        }
      }
      if (!checkWritePermissions.has(projectRootDir)) {
        checkWritePermissions.set(projectRootDir, []);
      }
      const checkWritePermission = checkWritePermissions.get(projectRootDir);

      if (checkWritePermission.length > 0) {
        await Promise.all(checkWritePermission.map((e)=>{
          return checkRemoteStoragePathWritePermission(projectRootDir, e);
        }));
        checkWritePermission.splice(0);
      }
    }
  } catch (err) {
    preparations.fail(ack, err);
    await updateProjectState(projectRootDir, "not-started");
    if (err.reason === "CANCELED") {
      getLogger(projectRootDir).debug(err.message);
    } else if (err.reason === "invalidRemoteStorage") {
      notifyUser(projectRootDir, `you do not have write permission to ${err.storagePath} on ${err.host}`);
    } else {
      notifyUser(projectRootDir, "fatal error occurred while preparing phase:", err);
    }
    removeSsh(projectRootDir);
    removeAllJWTServerPassphrase(projectRootDir);
    ack(err);
    return false;
  }

  //actual run
  //serializes any project-wide abort triggered by a failing task, so it can be awaited below
  //instead of being left as a dangling, unawaited event-listener promise.
  let stopOnFailure = Promise.resolve();
  try {
    const ee = new EventEmitter();
    _internal.eventEmitters.set(projectRootDir, ee);
    ee.on("componentStateChanged", ()=>{
      //send every level displayed by any client
      _internal.sendWorkflow(()=>{}, projectRootDir);
    });
    ee.on("projectStateChanged", _internal.sendProjectJson.bind(null, projectRootDir));
    ee.on("taskDispatched", _internal.sendTaskStateList.bind(null, projectRootDir));
    ee.on("taskCompleted", _internal.sendTaskStateList.bind(null, projectRootDir));
    ee.on("taskStateChanged", (task)=>{
      //sending the list walks the whole project directory and can take a while. Do not make the abort
      //below wait for it, or the dispatcher keeps dispatching the tasks after the failed one meanwhile
      //(a task after a failed task could be dispatched). sendTaskStateList never rejects (it logs its own errors).
      _internal.sendTaskStateList(projectRootDir);
      if (task.ignoreFailure === true || !["failed", "unknown"].includes(task.state)) {
        return;
      }
      stopOnFailure = stopOnFailure.then(async ()=>{
        //abort the rest of the project immediately (other running/pending branches).
        //do NOT force the project state to "stopped" here: the dispatcher's own natural
        //completion (unblocked by stopProject()) already concludes and stages the correct,
        //more specific outcome ("failed"/"unknown"). Forcing "stopped" here used to race
        //with and clobber that correct state, leaving prj.wheel.json incorrectly staged
        //(prj.wheel.json was git-added after a failure). pass the failing task's state through so the dispatcher records it
        //before being torn down, instead of racing the "taskCompleted" event for it.
        await stopProject(projectRootDir, task.state);
      }).catch((err)=>{
        //never let this chain reject - it is awaited from the finally block below purely to
        //ensure it has settled, not to propagate its outcome.
        getLogger(projectRootDir).warn("error while aborting project on task failure", err);
      });
    });
    ee.on("resultFilesReady", sendResultsFileDir.bind(null, projectRootDir));

    const { webhook } = await getProjectJson(projectRootDir);
    logger.trace(`webhook setting for ${projectRootDir}
`, webhook);
    if (typeof webhook !== "undefined" && typeof webhook.URL === "string") {
      if (webhook.project) {
        ee.on("projectStateChanged", async (projectJson)=>{
          const response = await axios.post(webhook.URL, projectJson);
          logger.debug("webhook called on projectStateChanged:", response.status, response.statusText);
          logger.trace(response);
        });
      }
      if (webhook.component) {
        ee.on("componentStateChanged", async (component)=>{
          const response = await axios.post(webhook.URL, component);
          logger.debug("webhook called componentStateChanged:", response.status, response.statusText);
          logger.trace(response);
        });
      }
    }

    await updateProjectROStatus(projectRootDir, true);
    await runProject(projectRootDir);
    await _internal.unlockIfFinished(projectRootDir);
  } catch (err) {
    notifyUser(projectRootDir, "fatal error occurred while parsing workflow:", err);
    await updateProjectState(projectRootDir, "failed");
    //runProject() (core/projectController.js) owns releaseRuntimeResources() (removeSsh/
    //removeExecuters/removeTransferrers) on every non-throwing exit (natural completion or
    //external stop) - only do it here as a safety net for the case where
    //runProject() threw before ever reaching its own cleanup (e.g. rootDispatcher.start()
    //itself rejected). Doing this unconditionally in a shared `finally` below used to always
    //fire on every exit path, including the external-stop one - racing stopProject()'s own
    //still-in-flight teardown of the very same SSH connections. This used to call removeSsh()
    //alone, leaking stale removeExecuters()/removeTransferrers() entries on this path
    //- use the same 3-point cleanup every other exit path uses instead.
    releaseRuntimeResources(projectRootDir);
    removeAllJWTServerPassphrase(projectRootDir);
    ack(err);
  } finally {
    //make sure any in-flight abort-on-failure work has fully settled before this handler
    //returns and its per-run event emitter/listeners get torn down below.
    await stopOnFailure;
    emitAll(projectRootDir, "projectJson", await getProjectJson(projectRootDir));
    await _internal.sendWorkflow(ack, projectRootDir);
    _internal.eventEmitters.delete(projectRootDir);
  }
  return;
}

/**
 * start a project from scratch (project state is "not-started")
 * @param {string} clientID - client's socket.io ID
 * @param {string} projectRootDir - project's root path
 * @param {Function} ack - socket.io ack callback
 * @returns {Promise<boolean|undefined>} - false if validation or preparation failed
 */
async function onRunProject(clientID, projectRootDir, ack) {
  if (!await runValidationPhase(projectRootDir, ack, "auto saved: project starting")) {
    return false;
  }
  //do not await - the actual run can take a long time, and projectOperator's operation
  //queue must not be blocked on it (e.g. stopProject needs to be able to interrupt a
  //running project). validation above already completed and acked on failure; on
  //success this function returns immediately so projectOperator can ack(true) without
  //waiting for the whole project to finish.
  runDispatcher(clientID, projectRootDir, ack).finally(()=>{
    return endRun(projectRootDir);
  });
  return true;
}
_internal.onRunProject = onRunProject;

/**
 * resume a project left in "stopped"/"failed"/"unknown" state without discarding progress -
 * already-finished components are skipped and a task stuck at "stage-out" only retries
 * the file transfer, never resubmitting its job (see Dispatcher's isStageOutResume)
 * @param {string} clientID - client's socket.io ID
 * @param {string} projectRootDir - project's root path
 * @param {Function} ack - socket.io ack callback
 * @returns {Promise<boolean|undefined>} - false if validation or preparation failed
 */
async function onContinueProject(clientID, projectRootDir, ack) {
  if (!await runValidationPhase(projectRootDir, ack, "auto saved: project continuing")) {
    return false;
  }
  //see onRunProject for why runDispatcher is intentionally not awaited here
  runDispatcher(clientID, projectRootDir, ack).finally(()=>{
    return endRun(projectRootDir);
  });
  return true;
}
_internal.onContinueProject = onContinueProject;

async function onStopProject(projectRootDir) {
  await stopProject(projectRootDir);
  //manual "stop project" must always win regardless of how it interleaves with the
  //dispatcher's own natural completion (which may also be concluding concurrently once
  //stopped) - force it so it is never silently dropped by the terminal-state guard.
  await updateProjectState(projectRootDir, "stopped", true);
  //explicitly lock editing until force-edit is clicked, rather than relying on
  //readOnly happening to already be true from before the run started
  await updateProjectROStatus(projectRootDir, true);
}
_internal.onStopProject = onStopProject;

/**
 * Restore a single component to its last committed state.
 * Handles the case where the component was renamed since the last commit by
 * reading the original path from HEAD's prj.wheel.json.
 * @param {string} clientID
 * @param {string} projectRootDir
 * @param {string} targetComponentID
 */
export async function onCleanComponent(clientID, projectRootDir, targetComponentID) {
  const componentDir = await getComponentDir(projectRootDir, targetComponentID);
  try {
    await flushEditorSavesFirst(projectRootDir);
    await askUnsavedFiles(clientID, projectRootDir, componentDir);
  } catch (err) {
    if (err.message === "canceled by user") {
      return;
    }
    throw err;
  }

  try {
    await resetInTurn(projectRootDir, ()=>{
      return resetComponent(projectRootDir, targetComponentID);
    });
  } catch (err) {
    notifyUser(projectRootDir, "clean component failed", err);
    return;
  }
  await Promise.all([
    _internal.sendWorkflow(null, projectRootDir),
    _internal.sendTaskStateList(projectRootDir),
    _internal.sendComponentTree(projectRootDir)
  ]);
}

async function resetComponent(projectRootDir, targetComponentID) {
  const componentDir = await getComponentDir(projectRootDir, targetComponentID);
  //Detect if the component was renamed since the last commit.
  //If so, restore the original directory from HEAD instead of running cleanProject,
  //which would fail because git checkout HEAD cannot find the renamed path.
  let headRelPath = null;
  try {
    const headPrjJsonStr = await gitPromise(projectRootDir, ["show", `HEAD:${projectJsonFilename}`], projectRootDir);
    const headPrjJson = JSON.parse(headPrjJsonStr);
    headRelPath = headPrjJson.componentPath[targetComponentID];
  } catch {
    //HEAD does not exist or component was not in HEAD; fall through to cleanProject
  }

  if (headRelPath && headRelPath !== componentDir) {
    //Component was renamed: restore prj.wheel.json and original dir from HEAD,
    //then unstage the renamed working-tree directory before removing it.
    await gitResetHEAD(projectRootDir, projectJsonFilename);
    await gitResetHEAD(projectRootDir, headRelPath);
    await gitPromise(projectRootDir, ["reset", "HEAD", "--", componentDir], projectRootDir);
    await gitClean(projectRootDir, componentDir);
  } else if (typeof headRelPath === "string") {
    //No rename: component is at the same path in HEAD, safe to restore from HEAD.
    await cleanProject(projectRootDir, componentDir);
  } else {
    //Component not committed yet (headRelPath is null/undefined): just unstage and remove.
    //Do not call git checkout HEAD since the component was never in HEAD.
    await gitResetHEAD(projectRootDir, projectJsonFilename);

    try {
      await gitPromise(projectRootDir, ["reset", "HEAD", "--", componentDir], projectRootDir);
    } catch {
      //Component directory may not be in the index; ignore
    }
    await gitClean(projectRootDir, componentDir);
  }
  bumpRevision(projectRootDir, "cleanComponent", { ID: targetComponentID });
}

/**
 * reconnect SSH to every remotehost this project still has pending deferred cleanups for,
 * run them, then disconnect again.
 * stopProject() unconditionally disconnects every SSH connection
 * on stop, but deliberately leaves deferredCleanupRegistry populated - a not-yet-executed
 * downstream task may still need the preserved remote-symlink target file if the project is
 * resumed. If the user cleans the project instead of resuming it, that entry never gets a
 * chance to run naturally (only runProject()'s own natural-completion path calls
 * runDeferredCleanups()), permanently leaking the preserved remote files. Since cleanProject
 * is only ever triggered by an explicit user action (the "clean" button), it is fine for this
 * to need a fresh password/passphrase prompt (via createSsh()'s askPassword callback) even
 * though the project is not running.
 * @param {string} clientID - socket's ID, used if createSsh needs to ask for a password
 * @param {string} projectRootDir - project's root path
 */
async function reconnectAndRunDeferredCleanups(clientID, projectRootDir) {
  const remotehostIDs = _internal.getDeferredCleanupRemotehostIDs(projectRootDir);
  if (remotehostIDs.length === 0) {
    return;
  }
  for (const id of remotehostIDs) {
    const hostinfo = _internal.remoteHost.get(id);
    if (!hostinfo) {
      getLogger(projectRootDir).warn(`remotehost ${id} is no longer defined; skipping its deferred cleanup`);
      continue;
    }
    await _internal.createSsh(projectRootDir, hostinfo.name, hostinfo, clientID, false);
  }
  await _internal.runDeferredCleanups(projectRootDir);
  _internal.removeSsh(projectRootDir);
}
_internal.reconnectAndRunDeferredCleanups = reconnectAndRunDeferredCleanups;

async function onCleanProject(clientID, projectRootDir) {
  try {
    await askUnsavedFiles(clientID, projectRootDir);
  } catch (err) {
    if (err.message === "canceled by user") {
      return;
    }
    throw err;
  }
  try {
    await clearProjectEdits(projectRootDir);
    await _internal.reconnectAndRunDeferredCleanups(clientID, projectRootDir);
    await Promise.all([
      cleanProject(projectRootDir),
      removeTempd(projectRootDir, "viewer"),
      removeTempd(projectRootDir, "download")
    ]);
  } finally {
    startProjectEdits(projectRootDir);
  }
  return true;
}
_internal.onCleanProject = onCleanProject;

async function onRevertProject(clientID, projectRootDir) {
  try {
    await askUnsavedFiles(clientID, projectRootDir);
  } catch (err) {
    if (err.message === "canceled by user") {
      return;
    }
    throw err;
  }
  await inTurn(projectRootDir, ()=>{
    return Promise.all([
      _internal.gitResetHEAD(projectRootDir),
      removeTempd(projectRootDir, "viewer"),
      removeTempd(projectRootDir, "download")
    ]);
  });
  return true;
}
_internal.onRevertProject = onRevertProject;

async function onSaveProject(projectRootDir, ack) {
  const projectJson = await getProjectJson(projectRootDir);
  const { readOnly, state: projectState } = projectJson;
  if (readOnly) {
    notifyUser(projectRootDir, "readOnly project can not be saved");
    return ack(new Error("project is read-only"));
  }
  if (!allowedOperations[projectState].includes("saveProject")) {
    notifyUser(projectRootDir, projectState, "project can not be saved");
    return ack(new Error(`${projectState} project is not allowed to save`));
  }
  if (projectJson.exportInfo && projectJson.exportInfo.notChanged) {
    projectJson.exportInfo.notChanged = false;
  }
  //the in-app text editor's saveFile is debounced (see rapid.js#onSaveFile); write the saves
  //still pending so that the commit below includes them
  await flushPendingSaves(projectRootDir);

  projectJson.state = "not-started";
  const filename = path.resolve(projectRootDir, projectJsonFilename);
  await writeJsonWrapper(filename, projectJson);
  await gitAdd(projectRootDir, filename);
  await setComponentStateR(projectRootDir, projectRootDir, "not-started", false, []);
  const saved = getRevision(projectRootDir);
  await gitCommit(projectRootDir);
  markSaved(projectRootDir, saved);
}
_internal.onSaveProject = onSaveProject;

import { isStarting } from "../mcp/editable.js";

async function projectOperator({ clientID, projectRootDir, ack, operation }) {
  if (isStarting(projectRootDir)) return ack(false);
  const projectState = await getProjectState(projectRootDir);
  //ignore disallowd operation for this state
  if (!allowedOperations[projectState].includes(operation)) {
    if (operation === "runProject") return ack(false);
    getLogger(projectRootDir).debug(`${operation} is not allowed at ${projectState} state`);
    return false;
  }
  try {
    if (operation !== "stopProject") await finishUndo(projectRootDir);
    preparations.begin(_internal.projectOperationQueues.get(projectRootDir), ack);

    switch (operation) {
      case "runProject": {
        //onRunProject/onContinueProject await validation (fast) themselves and
        //ack(errors) on rejection, then fire-and-forget the actual dispatch (which can
        //take a long time) - so awaiting the call here only waits for validation, not
        //the whole run. this must be awaited: without it, execution would fall through
        //to the shared ack(true) below before validation has had a chance to reject
        //the run and ack its own, real result first.
        const accepted = await _internal.selectRunHandler(projectState)(clientID, projectRootDir, ack);
        if (!accepted) {
          return false;
        }
        break;
      }
      case "stopProject":
        await _internal.onStopProject(projectRootDir, ack);
        break;
      case "cleanProject":
        await resetProject({ clientID, projectRootDir, ack, operation }, ()=>{
          return _internal.onCleanProject(clientID, projectRootDir, ack);
        });
        break;
      case "revertProject":
        await resetProject({ clientID, projectRootDir, ack, operation }, ()=>{
          return _internal.onRevertProject(clientID, projectRootDir, ack);
        });
        break;
      case "saveProject":
        await inTurn(projectRootDir, ()=>{
          return _internal.onSaveProject(projectRootDir, ack);
        });
        break;
    }
  } catch (e) {
    if (["PERSON_CHANGES", "RUN_IN_PROGRESS", "EDIT_IN_PROGRESS", "REVISION_CONFLICT", "PROJECT_MOVED"].includes(e.code)) return ack(e);
    notifyUser(projectRootDir, `${operation} failed`, e);
    ack(e);
  } finally {
    if (operation !== "runProject") {
      await Promise.all([
        _internal.sendWorkflow(null, projectRootDir),
        _internal.sendTaskStateList(projectRootDir),
        _internal.sendProjectJson(projectRootDir),
        _internal.sendComponentTree(projectRootDir)
      ]);
    }
  }
  getLogger(projectRootDir).debug(`${operation} handler finished`);
  return ack(true);
}
function getProjectOperationQueue(projectRootDir) {
  if (!_internal.projectOperationQueues.has(projectRootDir)) {
    const tmp = new SBS({
      name: "projectOperator",
      exec: projectOperator,
      submitHook: async (queue, { operation, clientID })=>{
        const last = queue.getLastEntry();
        if (last !== null && last.args.operation === operation) {
          getLogger(projectRootDir).debug("duplicated operation is ignored", operation);
          return false;
        }
        //flush operation queue if cleanProject is called
        if (operation === "cleanProject") {
          const putBack = setAside(clientID, queue);
          while (queue.size() > 0) {
            const [job] = queue.dequeue();
            job.args.ack?.(false);
          }
          putBack();
        }
        return true;
      }
    });
    _internal.projectOperationQueues.set(projectRootDir, tmp);
  }
  return _internal.projectOperationQueues.get(projectRootDir);
}
export async function onProjectOperation(clientID, projectRootDir, operation, ack) {
  if (isStarting(projectRootDir)) return ack(false);
  const queue = getProjectOperationQueue(projectRootDir);
  rememberCaller(ack);
  const rt = await queue.qsub({ operation, clientID, projectRootDir, ack });
  return rt;
}

/**
 * a client opened the workflow screen of the project (socket.io connection with projectRootDir).
 * if the project is holding, the monitoring of the jobs left by the previous server process is
 * resumed with this client, so that the password or passphrase of the remote host can be asked
 * to it. the clients are updated when the project leaves holding
 * @param {string} clientID - socket.io ID of the client
 * @param {string} projectRootDir - project's root path
 */
export async function onWorkflowScreenConnected(clientID, projectRootDir) {
  const state = await _internal.resumeHoldingJobs(projectRootDir, clientID);
  if (state === null) {
    return;
  }
  await Promise.all([
    _internal.sendWorkflow(null, projectRootDir),
    _internal.sendTaskStateList(projectRootDir),
    _internal.sendProjectJson(projectRootDir),
    _internal.sendComponentTree(projectRootDir)
  ]);
}

export const projectOperationQueues = _internal.projectOperationQueues;

export { _internal };
