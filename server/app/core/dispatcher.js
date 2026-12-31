/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import * as remoteShell from "../mcp/collab_core/remoteShell.js";
import { notifyUser as tellPerson } from "../logSettings.js";
import { recordConditionIssue } from "../mcp/collab_core/componentLog.js";
import { deliverJobFile } from "../mcp/collab_core/localJob.js";
import { assertCaseFolder, assertPlainNames, isReservedName, mayReplace, within } from "../mcp/collab_core/runPlaces.js";
import { allEnded, fillTemplate } from "../mcp/collab_core/templates.js";
import { closeTemplates } from "../mcp/collab_core/expressions.js";
import fs from "fs-extra";
import path from "path";
import { EventEmitter } from "events";
import { glob, hasMagic } from "glob";
import { minimatch } from "minimatch";
import { debounce } from "perfect-debounce";
import nunjucks from "nunjucks";
nunjucks.configure({ autoescape: true });
closeTemplates(nunjucks);
import { getLogger } from "../logSettings.js";
import { remoteHost, componentJsonFilename, filesJsonFilename, statusFilename, rsyncExcludeOptionOfWheelSystemFiles } from "../db/db.js";
import { getSsh, getSshHostinfo } from "./sshManager.js";
import { exec, execStageOut } from "./executer.js";
import { getDateString, writeJsonWrapper } from "../lib/utility.js";
import { sanitizePath, convertPathSep, replacePathsep } from "./pathUtils.js";
import { readJsonGreedy } from "./fileUtils.js";
import { addX } from "./fileUtils.js";
import { deliverFile, splitNestedDeliveries, makeRealDir, deliverFilesOnRemote, deliverFilesFromRemote, deliverFilesFromHPCISS, deliverFilesLocalToRemoteShared, deliverFilesRemoteToLocalShared, deliverFilesBetweenRemotes } from "./deliverFile.js";
import { paramVecGenerator, getParamSize, getFilenames, getParamSpacev2 } from "./parameterParser.js";
import { isLocal } from "../../../common/checkComponent.js";
import { isSameRemoteHost, translateSharedPath } from "./componentHostOperations.js";
import { setComponentStateR, syncComponentStateFrom } from "./componentState.js";
import { writeComponentJson, readComponentJson, readComponentJsonByID } from "./componentJsonIO.js";
import { isInitialComponent, removeDuplicatedComponent, hasStoragePath } from "./workflowComponent.js";
import { getChildren } from "./workflowUtil.js";
import { getStateFromChildren } from "./componentStateRule.js";
import { evalCondition, getRemoteWorkingDir, isFinishedState, isSubComponent } from "./dispatchUtils.js";
import {
  logTrace,
  logDebug,
  logInfo,
  logWarn,
  logError,
  notifyUser,
  _internal
} from "../logSettings.js";
import { cancelDispatchedTasks } from "./taskUtil.js";
import { eventEmitters } from "./global.js";
import { createTempd } from "./tempd.js";
import { viewerSupportedTypes, getFiletype } from "./viewerUtils.js";
import {
  loopInitialize,
  forGetNextIndex,
  getPrevIndex,
  getInstanceDirectoryName,
  keepLoopInstance,
  forIsFinished,
  forTripCount,
  whileGetNextIndex,
  whileIsFinished,
  foreachGetNextIndex,
  foreachGetPrevIndex,
  foreachIsFinished,
  foreachTripCount,
  foreachKeepLoopInstance,
  foreachSearchLatestFinishedIndex
} from "./loopUtils.js";
import { makeCmd } from "./psUtils.js";
import { overwriteByRsync } from "./rsync.js";
import { gfcp, gfrm, gfpcopy, gfptarCreate, setGfarmXattr } from "./gfarmOperator.js";
import { gatherComponentMetadata, componentMetadataToXml } from "./projectMetadataExporter.js";

const wheelSystemEnv = [
  "WHEEL_CURRENT_INDEX",
  "WHEEL_NEXT_INDEX",
  "WHEEL_PREV_INDEX",
  "WHEEL_FOR_START",
  "WHEEL_FOR_END",
  "WHEEL_FOR_STEP",
  "WHEEL_PS_PARAM",
  "WHEEL_FOREACH_LEN",
  "WHEEL_REMOTE_WORK"
];

const taskDB = new Map();
//private functions
/**
 * check if target path matches any skipCopy patterns.
 * as in .gitignore, a pattern without "/" matches a file or directory of that name at any level
 * under baseDir (a file in a lower component was not skipped), and a pattern with "/" is a path relative to baseDir.
 * a directory which matches is skipped with all its contents.
 * @param {string} target - absolute path to check
 * @param {string} baseDir - base directory path
 * @param {Array<string>} skipCopyPatterns - array of glob patterns
 * @returns {Promise<boolean>} - true if target matches any pattern
 */
async function shouldSkipCopy(target, baseDir, skipCopyPatterns) {
  if (!skipCopyPatterns || skipCopyPatterns.length === 0) {
    return false;
  }
  const segments = path.relative(baseDir, target).split(path.sep);
  for (const rawPattern of skipCopyPatterns) {
    const pattern = rawPattern.replace(/\/+$/, "");
    if (pattern === "") {
      continue;
    }
    if (pattern.includes("/")) {
      for (let i = 1; i <= segments.length; i++) {
        if (minimatch(segments.slice(0, i).join("/"), pattern, { dot: true })) {
          return true;
        }
      }
    } else if (segments.some((segment)=>{
      return minimatch(segment, pattern, { dot: true });
    })) {
      return true;
    }
  }
  return false;
}

/**
 * replace target files in bulkjob by nunjucks
 * @param {string} templateRoot - path of PS component's "template" directory
 * @param {string[]} targetFiles - filenames to be rewritten
 * @param {object} params - parameters for this instance directory
 * @param {number} bulkNumber - bulkjob id number
 */
async function replaceByNunjucksForBulkjob(templateRoot, targetFiles, params, bulkNumber) {
  return allEnded(
    targetFiles.map(async (targetFile)=>{
      const template = (await fs.readFile(within(templateRoot, path.resolve(templateRoot, targetFile), "read"))).toString();
      const temp = replacePathsep(targetFile);
      const arrTargetPath = temp.split(path.posix.sep);
      const targetFileNewname = `${bulkNumber}.${arrTargetPath[arrTargetPath.length - 1]}`;
      arrTargetPath.splice(-1, 1, targetFileNewname);
      const targetFilePath = arrTargetPath.join(path.posix.sep);
      const result = await fillTemplate(template, params);
      return fs.outputFile(within(templateRoot, path.resolve(templateRoot, targetFilePath), "write"), result);
    })
  );
}

/**
 * write used parameter to file
 * @param {string} templateRoot - path of PS component's "template" directory
 * @param {string[]} targetFiles - filenames to be rewritten
 * @param {object} params - parameters for this instance directory
 * @param {number} bulkNumber - bulkjob id number
 */
async function writeParameterSetFile(templateRoot, targetFiles, params, bulkNumber) {
  const paramsKeys = Object.keys(params);
  let data = "";
  let targetNum = 0;
  targetFiles.forEach((targetFile, index)=>{
    const label = `BULKNUM_${bulkNumber}`;
    const target = replacePathsep(targetFile);
    const targetKey = paramsKeys[index];
    const targetVal = params[targetKey];
    data += `${label}_TARGETNUM_${targetNum}_FILE="./${target}"\n${label}_TARGETNUM_${targetNum}_KEY="${targetKey}"\n${label}_TARGETNUM_${targetNum}_VALUE="${targetVal}"\n`;
    targetNum++;
  });
  if (data !== "") {
    await fs.writeFile(path.resolve(templateRoot, "parameterSet.wheel.txt"), data);
  }
}

/**
 * For each gather recipe entry that targets a remote child task component,
 * add the rendered srcName to the task instance's include list and remove it
 * from exclude (if present), so that stageOut will download those files even
 * when they are not explicitly listed in outputFiles or include.
 * @param {string} projectRootDir - project root directory
 * @param {string} instanceRoot - PS instance root directory
 * @param {Array} gatherRecipe - gather recipe whose srcNode entries are relative paths from instanceRoot
 * @param {object} params - current parameter vector values (used for nunjucks rendering)
 * @param {Function} logger - logging function
 * @returns {Promise<void>}
 */
async function addGatherFilesToRemoteTasks(projectRootDir, instanceRoot, gatherRecipe, params, logger) {
  for (const recipe of gatherRecipe) {
    if (!recipe.srcNode) {
      continue;
    }
    const taskDir = path.join(instanceRoot, recipe.srcNode);
    let taskComponent;
    try {
      taskComponent = await readComponentJson(taskDir);
    } catch (err) {
      logger(`addGatherFilesToRemoteTasks: failed to read component JSON at ${taskDir}`, err);
      continue;
    }
    if (isLocal(taskComponent)) {
      continue;
    }
    const renderedSrcName = await fillTemplate(recipe.srcName, params);
    if (Array.isArray(taskComponent.outputFiles) && taskComponent.outputFiles.some((f)=>{
      return f.name === renderedSrcName;
    })) {
      continue;
    }
    let modified = false;
    if (Array.isArray(taskComponent.exclude)) {
      const filtered = taskComponent.exclude.filter((e)=>{
        return e !== renderedSrcName;
      });
      if (filtered.length !== taskComponent.exclude.length) {
        taskComponent.exclude = filtered;
        logger(`addGatherFilesToRemoteTasks: removed ${renderedSrcName} from exclude in ${taskDir}`);
        modified = true;
      }
    }
    if (!Array.isArray(taskComponent.include)) {
      taskComponent.include = [];
    }
    if (!taskComponent.include.includes(renderedSrcName)) {
      taskComponent.include.push(renderedSrcName);
      logger(`addGatherFilesToRemoteTasks: added ${renderedSrcName} to include in ${taskDir}`);
      modified = true;
    }
    if (modified) {
      await writeComponentJson(projectRootDir, taskDir, taskComponent, true);
    }
  }
}

/**
 * parse workflow graph and dispatch ready tasks to executer
 * @param {string} projectRootDir - project's root path
 * @param {string} cwfID -          current dispatching workflow ID
 * @param {string} cwfDir -         current dispatching workflow directory (absolute path);
 * @param {string} startTime -      project start time
 * @param {object} componentPath -  componentPath in project Json
 * @param {object} env -             environment variables
 * @param {string } ancestorsType - comma separated ancestor components' type
 */
class Dispatcher extends EventEmitter {
  constructor(projectRootDir, cwfID, cwfDir, startTime, componentPath, env, ancestorsType) {
    super();
    this.projectRootDir = projectRootDir;
    this.cwfID = cwfID;
    this.cwfDir = cwfDir;
    this.projectStartTime = startTime;
    this.componentPath = componentPath;
    this.ancestorsType = ancestorsType;
    this.env = Object.assign({}, env);
    this.currentSearchList = [];
    this.pendingComponents = [];
    this.forceFinishedLoops = [];
    this.children = new Set(); //child dispatcher instance
    this.delegating = new Set(); //children (sub workflows, instances of loops and PS) which are being run
    this.loopsCalledInThisRun = new Set(); //IDs of the loops which _loopHandler is called for by this dispatcher
    this.runningTasks = []; //store currently running tasks from this dispatcher object
    this.needToRerun = false;
    if (!taskDB.has(this.projectRootDir)) {
      taskDB.set(this.projectRootDir, new Set());
    }
    this.dispatchedTasks = taskDB.get(this.projectRootDir); //store all dipatched tasks in this project
    this.hasFailedComponent = false;
    this.hasUnknownComponent = false;
    this.firstCall = true;
    this.on("taskCompleted", (state, task)=>{
      this.setStateFlag(state);
      if (state === "stage-out") {
        //task's own job already succeeded but the transfer did not complete this run
        this.hasFailedComponent = true;
      }
      if (task) {
        //remove by reference regardless of state: this event firing means the task's
        //execution attempt has concluded, even if it ends up stuck at "stage-out"
        this.runningTasks = this.runningTasks.filter((t)=>{
          return t !== task;
        });
      }
      this._reserveDispatch();
    });
  }

  _reserveDispatch() {
    if (this.listenerCount("dispatch") === 0) {
      this.needToRerun = true;
    } else {
      setImmediate(()=>{
        this.emit("dispatch");
      });
    }
  }

  async _asyncInit() {
    this.cwfJson = await readJsonGreedy(path.resolve(this.cwfDir, componentJsonFilename));
    //cleanupFlag is a number (0: remove files, 1: keep files, 2: same as parent).
    //keep the value given by the parent dispatcher if it is 2
    if (this.cwfJson.cleanupFlag !== 2) {
      this.doCleanup = this.cwfJson.cleanupFlag === 0;
    }
    //overwrite environment variables
    return true;
  }

  setStateFlag(state) {
    if (state === "unknown") {
      this.hasUnknownComponent = true;
    } else if (state === "failed") {
      this.hasFailedComponent = true;
    }
  }

  async _dispatchOneComponent(target) {
    try {
      if (target.state === "finished" && target.type === "if" && typeof target.conditionResult !== "boolean") {
        //a finished if run by a WHEEL which did not record the side it went to is evaluated again
        await this._cmdFactory(target.type).call(this, target);
      } else if (target.state === "finished") {
        logInfo(this.projectRootDir, `${this.cwfDir}/${target.name}`, "finished component don't re-run at this time");
        //a finished if goes to the same side as in the last run
        await this._addNextComponent(target, target.type === "if" && target.conditionResult === false);
      } else {
        await this._cmdFactory(target.type).call(this, target);
      }
    } catch (err) {
      await this._setComponentState(target, "failed");
      recordConditionIssue(this.projectRootDir, target.ID, err);
      this.hasFailedComponent = true;
      throw err;
    } finally {
      this.setStateFlag(target.state);
      if (isFinishedState(target.state)) {
        logInfo(this.projectRootDir, `${this.cwfDir}/${target.name}`, "finished component");
      }
      this._reserveDispatch();
    }
    return true;
  }

  async _dispatch() {
    try {
      logTrace(this.projectRootDir, this.cwfDir, "_dispatch called");
      if (this.firstCall) {
        await this._asyncInit();
        const childComponents = await getChildren(this.projectRootDir, this.cwfDir, true);
        const initialComponents = await Promise.all(
          childComponents.map(async (component)=>{
            if (await isInitialComponent(this.projectRootDir, component)) {
              return component;
            }
            return null;
          })
        );

        this.currentSearchList = initialComponents.filter((e)=>{
          return e !== null;
        });
        logDebug(this.projectRootDir, this.cwfDir, "initial components:", this.currentSearchList.map((e)=>{
          return e.name;
        }));
        this.firstCall = false;
      }
      logTrace(this.projectRootDir, this.cwfDir, `currentList: ${this.currentSearchList.map((e)=>{
        return e.name;
      })}`);

      const promises = [];
      for (const target of this.currentSearchList) {
        if (this.stoppedExternally) break;
        assertPlainNames(target, this.cwfDir);
        if (target.disable) {
          logInfo(this.projectRootDir, `${this.cwfDir}/${target.name}`, "disabled component");
          continue;
        }
        if (!await this._isReady(target)) {
          this.pendingComponents.push(target);
          continue;
        }
        await this._getInputFiles(target);
        await this._warnMissingInputFiles(target);
        if (!await this._checkMandatoryInputFilesExist(target)) {
          await this._setComponentState(target, "failed");
          this.hasFailedComponent = true;
          continue;
        }
        promises.push(this._dispatchOneComponent(target));
      }
      if (promises.length > 0) {
        await Promise.all(promises);
      }
      logDebug(this.projectRootDir, this.cwfDir, "search next components");

      //remove duplicated entry
      this.currentSearchList = removeDuplicatedComponent(this.pendingComponents);
      this.currentSearchList = await this._removeComponentsWhichHasDisabledDependency(this.currentSearchList);
      this.pendingComponents = [];
      //nothing is running and nothing left waiting can ever become ready (each is blocked on an
      //inputFile from a predecessor whose stage-out permanently failed) - conclude now instead of
      //registering another "dispatch" listener that would never fire again
      let permanentlyBlocked = false;
      if (this.runningTasks.length === 0 && this.currentSearchList.length > 0) {
        const stuckPairs = await Promise.all(this.currentSearchList.map(async (component)=>{
          return { component, stuck: await this._findStuckPredecessor(component) };
        }));
        permanentlyBlocked = stuckPairs.every(({ stuck })=>{
          return stuck !== null;
        });
        if (permanentlyBlocked) {
          const blockedNames = stuckPairs.map(({ component })=>{
            return component.name;
          }).join(", ");
          const stuckNames = Array.from(new Set(stuckPairs.map(({ stuck })=>{
            return stuck.name;
          }))).join(", ");
          notifyUser(this.projectRootDir,
            `project failed: ${blockedNames} can never start because required input file(s) from ${stuckNames} were never delivered (stage-out stuck). Resolve the transfer and re-run to continue.`);
        }
      }
      if (this.stoppedExternally) return true;
      if (permanentlyBlocked || this._isFinished()) {
        const state = this._getState();
        this.emit("done", state);
      } else {
        logTrace(this.projectRootDir, this.cwfDir, "waiting component", this.currentSearchList.map((e)=>{
          return e.name;
        }));

        this.once("dispatch", this._dispatch);
      }
      if (this.needToRerun) {
        this.needToRerun = false;
        logTrace(this.projectRootDir, this.cwfDir, "revoke _dispatch()");
        return this._reserveDispatch();
      }
      return true;
    } catch (e) {
      this.emit("error", e);
      return false;
    }
  }

  async _hasDisabledDependency(component) {
    if ((!component.previous || component.previous.length === 0)
      && (!component.inputFiles || component.inputFiles.length === 0)) {
      return false;
    }
    if (component.previous) {
      for (const ID of component.previous) {
        const previous = await this._getComponent(ID);
        if (!previous.disable) {
          return false;
        }
        const rt = await this._hasDisabledDependency(previous);
        if (!rt) {
          return false;
        }
      }
    }
    if (component.inputFiles) {
      for (const inputFile of component.inputFiles) {
        for (const src of inputFile.src) {
          if (src.srcNode === component.parent) {
            continue;
          }
          const previousF = await this._getComponent(src.srcNode);
          if (!previousF.disable) {
            return false;
          }
          const rtF = await this._hasDisabledDependency(previousF);
          if (!rtF) {
            return false;
          }
        }
      }
    }
    return true;
  }

  /**
   * search disabled component recursively in upward direction
   * @param {object[]} components - start point components for searching
   * @returns {object[]} - component list which do not have disabled dependency
   */
  async _removeComponentsWhichHasDisabledDependency(components) {
    const shouldBeRemoved = await Promise.all(components.map(async (component)=>{
      return this._hasDisabledDependency(component);
    }));
    return components.filter((v, index)=>{
      return !shouldBeRemoved[index];
    });
  }

  _getState() {
    let state = "finished";
    if (this.hasUnknownComponent) {
      state = "unknown";
    } else if (this.hasFailedComponent) {
      state = "failed";
    } else if (this.stoppedExternally) {
      //a plain external stop, reported only once (_getState() did not return "stopped" before)
      //hasUnknownComponent/hasFailedComponent are ruled out. stopProject() is also called
      //when a task's own failure aborts the rest of the project (the "taskStateChanged"
      //listener in handlers/projectController.js) - that path already records the failure
      //via setStateFlag() before remove() runs, so hasFailedComponent/hasUnknownComponent
      //(checked above) correctly take priority over stoppedExternally in that case,
      //matching the existing "failed must not be clobbered by stopped" contract (see that
      //listener).
      state = "stopped";
    }
    return state;
  }

  /**
   * decide the state of this workflow from its direct children when the dispatcher is over
   * (done or stop). the children which are being run (sub workflows, instances of loops and PS)
   * are waited for, so that their own state is written before
   * @param {string} stateByOldRule - state by the flags set while running (_getState())
   * @returns {Promise<string>} - unknown, failed, running (not all the children are finished) or finished
   */
  async _settleState(stateByOldRule) {
    await Promise.allSettled(Array.from(this.delegating));
    const state = await getStateFromChildren(this.projectRootDir, this.cwfDir);
    this._logStateByOldRule(state, stateByOldRule);
    return state;
  }

  _logStateByOldRule(state, stateByOldRule) {
    logTrace(this.projectRootDir, this.cwfDir, `state decided from the children: ${state} (by the old rule: ${stateByOldRule})`);
  }

  _isFinished() {
    logTrace(this.projectRootDir, this.cwfDir, "number of running task, waiting component =", this.runningTasks.length, ",", this.currentSearchList.length);
    return this.runningTasks.length === 0 && this.currentSearchList.length === 0;
  }

  async start() {
    if (this.listenerCount("dispatch") === 0) {
      this.once("dispatch", this._dispatch);
    }
    return new Promise((resolve, reject)=>{
      for (const child of this.children) {
        child.start()
          .then(()=>{
            this.children.forEach((e)=>{
              if (e.done) {
                this.children.delete(e);
              }
            });
          })
          .catch((e)=>{ this.onError(e); });
      }
      const removeSettleListeners = ()=>{
        this.removeListener("dispatch", this._dispatch);
        /*eslint-disable no-use-before-define */
        this.removeListener("error", onError);
        this.removeListener("done", this.onDone);
        this.removeListener("stop", onStop);
        /*eslint-enable no-use-before-define */
      };
      let settled = false;
      //never call this.onDone directly except for _jumpHandler
      this.onDone = (stateByOldRule)=>{
        if (settled) {
          return;
        }
        settled = true;
        logTrace(this.projectRootDir, this.cwfDir, "dispatcher finished");
        removeSettleListeners();
        resolve(this._settleState(stateByOldRule));
      };
      const onError = (err)=>{
        logTrace(this.projectRootDir, this.cwfDir, "dispatcher terminated with", err);
        removeSettleListeners();
        reject(err);
      };
      const onStop = ()=>{
        if (settled) {
          return;
        }
        settled = true;
        logTrace(this.projectRootDir, this.cwfDir, "dispatcher stopped externally");
        //the old rule is evaluated when it is stopped, as it was before
        const stateByOldRule = this._getState();
        removeSettleListeners();
        //"stop" fires both for a genuine external stop (remove(), the whole project being
        //aborted because a task failed, or a manual "stop project") and for _jumpHandler's
        //"break" handling (a normal, successful in-workflow loop exit calling pause()
        //directly) - stoppedExternally (set by remove() itself) distinguishes the two. either
        //way the state is decided from the direct children (_settleState), and a workflow which
        //is not finished stays running (runProject() makes the project stopped).
        //settle start()'s promise with the current outcome instead of leaving it pending
        //forever either way - otherwise the caller (runProject()) hangs indefinitely and
        //never reaches its own state update/cleanup, which in turn leaves the project stuck
        //instead of concluding.
        //
        //note for the genuine-external-stop case: pause()/remove() (which
        //triggered this) is still busy recursively canceling nested job tasks - using the
        //project's SSH connections - well after this resolves, since pause() emits "stop"
        //synchronously before awaiting that cancellation. The caller (runProject()) must not
        //also run its own SSH/executer/transferrer teardown once this resolves - that races
        //the still-in-flight cancellation and can disconnect SSH out from under it. Whoever
        //called pause()/remove() (stopProject()) already owns that teardown once its own
        //await on remove() finishes.
        resolve(this._settleState(stateByOldRule));
      };
      this.once("done", this.onDone);
      this.once("error", onError);
      this.once("stop", onStop);

      setImmediate(()=>{
        this.emit("dispatch");
      });
    });
  }

  async pause() {
    const p = [];
    p.push(cancelDispatchedTasks(this.runningTasks));
    this.emit("stop");
    this.removeListener("dispatch", this._dispatch);

    for (const child of this.children) {
      p.push(child.pause());
    }
    return Promise.all(p);
  }

  async remove() {
    //record that this was a genuine external stop before pause()
    //synchronously emits "stop" below - pause() is also called directly by _jumpHandler's
    //"break" handling (a normal, successful in-workflow loop exit, not a stop), so the flag
    //must be set here, the one and only caller of remove() (stopProject()), rather than
    //unconditionally inside the "stop" handler itself.
    this.stoppedExternally = true;
    await this.pause();
    const p = [];
    for (const child of this.children) {
      p.push(child.remove());
    }
    await Promise.all(p);
    this.children.clear();
    this.currentSearchList = [];
    this.pendingComponents = [];
  }

  async _addNextComponent(component, useElse = false) {
    let nextComponentIDs = [];
    const componentsWithoutNextProp = ["source", "viewer", "storage", "hpciss", "hpcisstar"];
    if (!componentsWithoutNextProp.includes(component.type)) {
      nextComponentIDs = useElse ? Array.from(component.else) : Array.from(component.next);
    }
    if (Object.prototype.hasOwnProperty.call(component, "outputFiles")) {
      const behindIfComponentList = await this._getBehindIfComponentList(component);
      component.outputFiles.forEach((outputFile)=>{
        const tmp = outputFile.dst.map((e)=>{
          if (behindIfComponentList.indexOf(e.dstNode) >= 0) {
            return null;
          }
          if (Object.prototype.hasOwnProperty.call(e, "origin")) {
            return null;
          }
          if (e.dstNode !== component.parent) {
            return e.dstNode;
          }
          return null;
        }).filter((e)=>{
          return e !== null;
        });
        Array.prototype.push.apply(nextComponentIDs, tmp);
      });
    }
    nextComponentIDs = Array.from(new Set(nextComponentIDs))
      .filter((id)=>{
        return !this.currentSearchList.some((e)=>{
          return e.ID === id;
        });
      });
    const nextComponents = await Promise.all(nextComponentIDs.map(async (id)=>{
      const tmp = await this._getComponent(id);
      return tmp;
    }));

    Array.prototype.push.apply(this.pendingComponents, nextComponents);
  }

  //remove WHEEL system env and merge component native env and parent component env
  setEnv(component) {
    if (component.env) {
      wheelSystemEnv.forEach((envname)=>{
        if (Object.prototype.hasOwnProperty.call(component.env, envname)) {
          delete component.env[envname];
        }
      });
    }
    component.env = Object.assign({}, this.env, component.env);
  }

  //pick up components which is in downstream of file-flow and behind if component
  async _getBehindIfComponentList(component) {
    const behindIfComponetList = [];
    for (const outputFile of component.outputFiles) {
      for (const e of outputFile.dst) {
        const dstComponent = await this._getComponent(e.dstNode);
        if (dstComponent.type === "viewer" || dstComponent.type === "storage") {
          continue;
        }
        if (Array.isArray(dstComponent.previous)) {
          const prviousCmp = await Promise.all(dstComponent.previous.map((id)=>{
            return this._getComponent(id);
          }));
          prviousCmp.forEach((cmp)=>{
            if (cmp.type === "if") {
              behindIfComponetList.push(e.dstNode);
            }
          });
        }
      }
    }
    return behindIfComponetList;
  }

  async _dispatchTask(component) {
    logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_dispatchTask called");
    const isStageOutResume = component.state === "stage-out";
    if (!isStageOutResume) {
      await this._setComponentState(component, "running");
      component.dispatchedTime = getDateString(true, true);
      component.startTime = "not started"; //to be assigned in executer
      component.endTime = "not finished"; //to be assigned in executer
      component.preparedTime = null; //to be assigned in executer
      component.jobSubmittedTime = null; //to be assigned in executer
      component.jobStartTime = null; //to be assigned in executer
      component.jobEndTime = null; //to be assigned in executer
    }
    component.projectStartTime = this.projectStartTime;
    component.projectRootDir = this.projectRootDir;
    component.workingDir = path.resolve(this.cwfDir, component.name);
    component.emitForDispatcher = this.emit.bind(this);
    if (component.type === "stepjobTask") {
      const parentComponent = await readComponentJsonByID(this.projectRootDir, component.parent);
      component.host = parentComponent.host;
      component.queue = parentComponent.queue;
      component.parentName = parentComponent.name;
    }

    component.ancestorsName = replacePathsep(path.relative(component.projectRootDir, path.dirname(component.workingDir)));
    component.ancestorsType = this.ancestorsType;
    if (component.cleanupFlag === 2) {
      component.doCleanup = this.doCleanup;
    } else {
      component.doCleanup = component.cleanupFlag === 0;
    }
    if (!isStageOutResume) {
      if (component.usePSSettingFile === true) {
        await this._bulkjobHandler(component);
      }
      this.setEnv(component);
      component.parentType = this.cwfJson.type;

      //Add execute permission to script and checker
      const scriptPath = path.resolve(component.workingDir, component.script);
      await addX(scriptPath);
      if (component.checker) {
        const checkerPath = path.resolve(component.workingDir, component.checker);
        await addX(checkerPath);
      }
    }

    if (this.stoppedExternally) {
      await writeComponentJson(this.projectRootDir, component.workingDir, component, true);
      return;
    }
    const execFn = isStageOutResume ? execStageOut : exec;
    this.runningTasks.push(component);
    execFn(component).catch((e)=>{
      logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "failed. rt=", component.rt);
      if (e?.code === "REMOTE_TEXT_REFUSED") tellPerson(this.projectRootDir, `${component.name}: ${e.message}`);
      logTrace(this.projectRootDir, component.workingDir, "failed due to", e);
    });
    //exec is async function but dispatcher never wait end of task execution
    //it cause error if cancel taskJobs which is waiting for job submittion limit
    this.dispatchedTasks.add(component);
    const ee = eventEmitters.get(this.projectRootDir);
    if (ee) {
      ee.emit("taskDispatched", component);
    }
    await writeComponentJson(this.projectRootDir, component.workingDir, component, true);
    await this._addNextComponent(component);
  }

  async _checkIf(component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_checkIf called");
    await this._setComponentState(component, "running");
    const childDir = path.resolve(this.cwfDir, component.name);
    this.setEnv(component);
    const condition = await evalCondition(this.projectRootDir, component.condition, childDir, component.env);
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "condition check result=", condition);
    //which side it went to (true: then, false: else), written with the state below. it is needed
    //to follow the same side when the finished if is passed again in a re-run
    component.conditionResult = Boolean(condition);
    await this._addNextComponent(component, !condition);
    await this._setComponentState(component, "finished");
  }

  async _delegate(component, needEventHandler, templateComponent) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_delegate called");
    const childDir = path.resolve(this.cwfDir, component.name);
    //PS instance component is called in template component's dispatcher.
    //_setComponentState should not be called for PS because it write template component's component JSON file
    if (component.type !== "parameterStudy") {
      await this._setComponentState(component, "running");
    } else {
      component.state = "running";
      await fs.writeJson(path.resolve(childDir, componentJsonFilename), component);
      const ee = eventEmitters.get(this.projectRootDir);
      if (ee) {
        ee.emit("componentStateChanged", component);
      }
    }
    if (this.stoppedExternally) await new Promise(()=>{}); //a stopped run goes no further
    const ancestorsType = typeof this.ancestorsType === "string" ? `${this.ancestorsType}/${component.type}` : component.type;
    const childEnv = Object.assign({}, this.env, component.env);
    const child = new Dispatcher(this.projectRootDir, component.ID, childDir, this.projectStartTime,
      this.componentPath, childEnv, ancestorsType);
    //for the child whose cleanupFlag is "same as parent"
    child.doCleanup = this.doCleanup;
    if (needEventHandler) {
      child.on("break", async ()=>{
        logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "break event recieved from", child.cwfDir);
        this.forceFinishedLoops.push(templateComponent.ID);
      });
    }
    this.children.add(child);

    const running = (async ()=>{
      try {
        component.state = await child.start();
      } catch (error) {
        if (templateComponent && child.hasFailedComponent) {
          component.state = "failed";
          await writeComponentJson(this.projectRootDir, childDir, component, true);
        }
        throw error;
      }
      await writeComponentJson(this.projectRootDir, childDir, component, true);
      if (child.stoppedExternally) return;
      //if component type is not workflow, it must be copied component of PS, for, while or foreach
      //so, it is no need to emit "componentStateChanged" here.
      if (component.type === "workflow" || component.type === "stepjob") {
        const ee = eventEmitters.get(this.projectRootDir);
        if (ee) {
          ee.emit("componentStateChanged", component);
        }
      }
    })();
    //the state of this workflow is decided after the state of the child is written (_settleState)
    this.delegating.add(running);

    //exception should be catched in caller
    try {
      await running;
      //a stopped run goes no further. wait here, not in running: _settleState waits for running
      if (child.stoppedExternally) await new Promise(()=>{});
    } finally {
      this.delegating.delete(running);
      await this._addNextComponent(component);
      setImmediate(()=>{
        this.emit("dispatch");
      });
    }
  }

  async _loopFinalize(component, lastDir) {
    const dstDir = path.resolve(this.cwfDir, component.originalName);
    if (lastDir !== dstDir) {
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "copy", lastDir, "to", dstDir);
      await fs.copy(lastDir, dstDir, { overwrite: true, dereference: true }); //dst will be overwrite always
    }
    if (component.keep === 0 && lastDir !== dstDir) {
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "remove last instance dir because keep is set to 0");
      await fs.remove(lastDir);
    }

    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "loop finished");
    delete component.initialized;
    delete component.currentIndex;
    delete component.prevIndex;
    delete component.subComponent;
    component.name = component.originalName;
    await this._addNextComponent(component);
    //unknown takes priority over failed, as in _getState()
    component.state = component.hasUnknown ? "unknown" : component.hasFaild ? "failed" : "finished";
    const componentDir = this._getComponentDir(component.ID);
    await writeComponentJson(this.projectRootDir, componentDir, component, true);
  }

  async _loopHandler(getNextIndex, getPrevIndex, isFinished, getTripCount, keepLoopInstance, component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_loopHandler called");

    //a loop left running when the project was stopped is restarted as well as a not-started one.
    //it is running in the later trips of this run too, so only the first call in this run is checked
    const leftRunning = component.state === "running" && !this.loopsCalledInThisRun.has(component.ID);
    this.loopsCalledInThisRun.add(component.ID);
    if (component.initialized && component.currentIndex !== null && (component.state === "not-started" || leftRunning)) {
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "restarting from", component.currentIndex);
      component.restarting = true;
      component.childLoopRunning = false;
    }
    if (!component.restarting && component.childLoopRunning) {
      //send back itself to searchList for next loop trip
      this.pendingComponents.push(component);
      return Promise.resolve();
    }

    //set current loop index
    if (!component.initialized) {
      await loopInitialize(component, getTripCount, this.cwfDir);
    } else if (component.restarting) {
      let done = false;
      const currentInstanceDir = path.resolve(this.cwfDir, getInstanceDirectoryName(component, component.currentIndex, component.name));
      if (await fs.pathExists(currentInstanceDir)) {
        const { state } = await readComponentJson(currentInstanceDir);
        if (state === "finished") {
          component.prevIndex = component.currentIndex;
          component.currentIndex = getNextIndex(component);
          done = true;
        }
      }
      if (!done) {
        const prevIndex = getPrevIndex(component, true);
        if (component.type === "foreach" && prevIndex === null) {
          const index = await foreachSearchLatestFinishedIndex(component, this.cwfDir);
          component.currentIndex = index;
          component.currentIndex = getNextIndex(component);
          component.prevIndex = index;
        } else {
          component.currentIndex = prevIndex;
          component.currentIndex = getNextIndex(component);
          component.prevIndex = prevIndex;
        }
      }
    } else {
      component.prevIndex = component.currentIndex;
      component.currentIndex = getNextIndex(component);
    }
    await this._setComponentState(component, "running");
    //_setComponentState skips writing if state is unchanged (already "running" from prior iterations).
    //Force-write to always persist loop progress fields (currentIndex, prevIndex, numFinished, etc.)
    await writeComponentJson(this.projectRootDir, this._getComponentDir(component.ID), component, true);
    component.childLoopRunning = true;

    //update env
    component.env.WHEEL_CURRENT_INDEX = component.currentIndex;
    component.env.WHEEL_PREV_INDEX = getPrevIndex(component);
    const nextIndex = getNextIndex(component);
    component.env.WHEEL_NEXT_INDEX = nextIndex !== null ? nextIndex : "";

    let srcDirName = component.name;
    if (getPrevIndex(component) !== null) {
      srcDirName = getInstanceDirectoryName(component, component.prevIndex, component.originalName);
    }
    const srcDir = path.resolve(this.cwfDir, srcDirName);

    //end determination
    const envForWhileIsFinished = Object.assign({}, this.env, component.env);
    if (this.forceFinishedLoops.includes(component.ID) || await isFinished(component, envForWhileIsFinished)) {
      await this._loopFinalize(component, srcDir);
      return Promise.resolve();
    }

    //send back itself to searchList for next loop trip
    this.pendingComponents.push(component);

    const newComponent = structuredClone(component);
    newComponent.name = getInstanceDirectoryName(component, component.currentIndex, component.originalName);
    newComponent.subComponent = true;
    newComponent.env = Object.assign({}, this.env, component.env);
    if (!newComponent.env) {
      newComponent.env = {};
    }

    const dstDir = path.resolve(this.cwfDir, newComponent.name);

    try {
      //loopInitialize() already picked an instanceDirSeparator that should
      //avoid any collision up front - this is just a defensive fallback in
      //case the filesystem changed after loop start. A loop's own previous
      //instance directory always shares the loop template's ID
      //(structuredClone never regenerates it); anything else at this path -
      //including a non-component file/directory - is a real collision and
      //must not be silently overwritten/erased (a component with the same name as an instance
      //was overwritten)
      if (await fs.pathExists(dstDir)) {
        const existingJson = await readComponentJson(dstDir).catch(()=>{
          return null;
        });
        if (existingJson === null || existingJson.ID !== component.ID) {
          throw new Error(`instance directory name collision: "${newComponent.name}" already exists and would be overwritten by loop component "${component.originalName}"`);
        }
      }
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "copy from", srcDir, "to", dstDir);
      const skipCopyPatterns = component.skipCopy || [];
      await fs.copy(srcDir, dstDir, {
        dereference: true,
        filter: async (target)=>{
          logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "copy filter on :", target);
          if (srcDir === target) {
            return true;
          }
          if (path.basename(target) === statusFilename) {
            return false;
          }
          if (await shouldSkipCopy(target, srcDir, skipCopyPatterns)) {
            logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "skipping copy due to skipCopy pattern:", target);
            return false;
          }
          const subComponent = await isSubComponent(target);
          return !subComponent;
        }
      });
      //overwrited only newer files in template component
      if (component.restarting) {
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "overwrite by rsync");
        const { stdout, stderr } = await overwriteByRsync(path.resolve(this.cwfDir, component.name), dstDir);
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "output from rsync");
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, stdout);
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, stderr);
        delete component.restarting;
      }
      await setComponentStateR(this.projectRootDir, dstDir, "not-started", true);
      await writeComponentJson(this.projectRootDir, dstDir, newComponent, true);
      await this._delegate(newComponent, true, component);

      //remove old instance
      if (Number.isInteger(component.keep) && component.keep > 0) {
        await keepLoopInstance(component, this.cwfDir);
      } else if (component.keep === 0 && srcDirName !== component.name) {
        await fs.remove(srcDir);
      }

      if (newComponent.state === "unknown") {
        //counted as failed in the progress (not finished successfully), and the loop becomes unknown
        component.hasUnknown = true;
        ++component.numFailed;
      } else if (newComponent.state === "failed") {
        component.hasFaild = true;
        ++component.numFailed;
      } else if (newComponent.state === "finished") {
        //an instance which is not finished (the project was stopped) is run again in the re-run
        ++component.numFinished;
      }
      //Write updated component JSON
      const templateRoot = path.resolve(this.cwfDir, component.name);
      await writeComponentJson(this.projectRootDir, templateRoot, component, true);
      //Emit component state changed for the loop component itself
      const ee = eventEmitters.get(this.projectRootDir);
      if (ee) {
        ee.emit("componentStateChanged", component);
      }
    } catch (e) {
      if (typeof e !== "string") {
        e.index = component.currentIndex;
      }
      logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "fatal error occurred during loop child dispatching.", e);
      throw e;
    }
    if (component.childLoopRunning) {
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "finished for index =", component.currentIndex);
      component.childLoopRunning = false;
    }
    return Promise.resolve();
  }

  async _getTargetFile(component) {
    const templateRoot = path.resolve(this.cwfDir, component.name);
    const paramSettingsFilename = path.resolve(templateRoot, component.parameterFile);
    const paramSettings = await readJsonGreedy(paramSettingsFilename).catch((err)=>{
      logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "parameter file read failed", err);
      throw err;
    });
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "read prameter setting done. version =", paramSettings.version);
    //treat single value as array contains single element
    if (Object.prototype.hasOwnProperty.call(paramSettings, "targetFiles") && typeof paramSettings.targetFiles === "string") {
      paramSettings.targetFiles = [paramSettings.targetFiles];
    }
    if (Object.prototype.hasOwnProperty.call(paramSettings, "target_file") && typeof paramSettings.target_file === "string") {
      paramSettings.target_file = [paramSettings.target_file];
    }
    if (!Object.prototype.hasOwnProperty.call(paramSettings, "targetFiles") && Object.prototype.hasOwnProperty.call(paramSettings, "target_file")) {
      paramSettings.targetFiles = paramSettings.target_file;
    }

    //convert id to relative path from PS component
    const targetFiles = Object.prototype.hasOwnProperty.call(paramSettings, "targetFiles")
      ? paramSettings.targetFiles.map((e)=>{
          if (Object.prototype.hasOwnProperty.call(e, "targetName")) {
            const targetDir = Object.prototype.hasOwnProperty.call(e, "targetNode") ? path.relative(templateRoot, this._getComponentDir(e.targetNode)) : "";
            return path.join(targetDir, e.targetName);
          }
          return e;
        })
      : [];

    return { templateRoot, paramSettingsFilename, paramSettings, targetFiles };
  }

  async _PSHandler(component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_PSHandler called");
    if (component.initialized && component.state === "not-started") {
      component.restarting = true;
    }
    await this._setComponentState(component, "running");
    component.initialized = true;
    const { templateRoot, paramSettingsFilename, paramSettings, targetFiles } = await this._getTargetFile(component);

    const scatterRecipe = Object.prototype.hasOwnProperty.call(paramSettings, "scatter")
      ? paramSettings.scatter
          .map((e)=>{
            return {
              srcName: e.srcName,
              dstNode: path.relative(templateRoot, this._getComponentDir(e.dstNode)),
              dstName: e.dstName
            };
          })
      : [];
    const gatherRecipe = Object.prototype.hasOwnProperty.call(paramSettings, "gather")
      ? paramSettings.gather.map((e)=>{
          return {
            srcName: e.srcName,
            srcNode: path.relative(templateRoot, this._getComponentDir(e.srcNode)),
            dstName: e.dstName
          };
        })
      : [];

    const [getParamSpace, getScatterFiles, scatterFiles, gatherFiles, rewriteTargetFile] = makeCmd(paramSettings);
    const paramSpace = await getParamSpace(templateRoot);

    //ignore all filenames in file type parameter space and parameter study setting file
    const ignoreFiles = [componentJsonFilename, paramSettingsFilename]
      .concat(
        getFilenames(paramSpace),
        targetFiles,
        await getScatterFiles(templateRoot, paramSettings)
      ).map((e)=>{
        return path.resolve(templateRoot, e);
      });

    const promises = [];
    component.numTotal = getParamSize(paramSpace);
    //reset counter
    component.numFailed = 0;
    component.numFinished = 0;
    let hasUnknownInstance = false;

    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "start paramSpace loop");

    const updateComponentJson = debounce(async ()=>{
      const ee = eventEmitters.get(this.projectRootDir);
      if (ee) {
        ee.emit("componentStateChanged", component);
      }
      return writeComponentJson(this.projectRootDir, templateRoot, component, true);
    });
    for (const paramVec of paramVecGenerator(paramSpace)) {
      const caseName = sanitizePath(paramVec.reduce((p, e)=>{
        return `${p}_${e.key}_${e.value}`;
      }, component.name));
      assertCaseFolder(this.projectRootDir, this.componentPath, path.resolve(this.cwfDir, caseName), component.ID);
    }
    //templateRoot's descendants (e.g. the task shown when navigating into this PS component)
    //are only ever copied FROM to create each parameter instance and are never themselves
    //executed, so pick one instance to sync their post-run state back from once the run
    //finishes (the status of the components was not shown correctly at the end). prefer a failed instance so a failure is visible there too.
    let representativeInstanceRoot = null;
    let representativeIsFailure = false;
    for (const paramVec of paramVecGenerator(paramSpace)) {
      const params = paramVec.reduce((p, c)=>{
        p[c.key] = c.value;
        return p;
      }, {});
      const newName = sanitizePath(paramVec.reduce((p, e)=>{
        return `${p}_${e.key}_${e.value}`;
      }, component.name));
      const instanceRoot = path.resolve(this.cwfDir, newName);
      //skip finished component while restarting
      if (component.restarting) {
        const instanceComponentJson = await readJsonGreedy(path.resolve(instanceRoot, componentJsonFilename));
        if (isFinishedState(instanceComponentJson.state)) {
          continue;
        }
      }

      const options = { overwrite: component.forceOverwrite };
      options.filter = function (filename) {
        return !ignoreFiles.includes(filename);
      };
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "copy from", templateRoot, "to", instanceRoot);
      if (!component.restarting) {
        await fs.copy(templateRoot, instanceRoot, options);
      } else {
        const { stdout, stderr } = await overwriteByRsync(templateRoot, instanceRoot, ignoreFiles);
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "output from rsync");
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, stdout);
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, stderr);
      }

      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "copy files which is used as parameter");
      await Promise.all(paramVec.filter((e)=>{
        return e.type === "file";
      }).map((e)=>{
        return e.value;
      })
        .map((e)=>{
          const src = within(templateRoot, path.resolve(templateRoot, e), "read");
          const dst = within(instanceRoot, path.resolve(instanceRoot, e), "write");
          logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "parameter: copy from", src, "to", dst);
          return fs.copy(src, dst, { overwrite: component.forceOverwrite });
        }));

      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "scatter files");
      await scatterFiles(templateRoot, instanceRoot, scatterRecipe, params, logTrace.bind(null, this.projectRootDir, `${this.cwfDir}/${component.name}`), component.restarting);
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "rewrite target files");
      await rewriteTargetFile(templateRoot, instanceRoot, targetFiles, params);

      const newComponent = structuredClone(component);
      newComponent.name = newName;
      newComponent.subComponent = true;
      const newComponentFilename = path.join(instanceRoot, componentJsonFilename);
      if (!await fs.pathExists(newComponentFilename)) {
        await writeComponentJson(this.projectRootDir, instanceRoot, newComponent, true);
      }
      if (!newComponent.env) {
        newComponent.env = {};
      }

      for (const key in params) {
        const value = params[key];
        newComponent.env[`WHEEL_PS_PARAM_${key}`] = value;
      }
      await addGatherFilesToRemoteTasks(this.projectRootDir, instanceRoot, gatherRecipe, params, logTrace.bind(null, this.projectRootDir, `${this.cwfDir}/${component.name}`));
      const p = this._delegate(newComponent)
        .then(()=>{
          if (newComponent.state === "finished") {
            ++(component.numFinished);
          } else if (newComponent.state === "failed") {
            ++(component.numFailed);
          } else if (newComponent.state === "unknown") {
            //counted as failed in the progress (not finished successfully), and the PS becomes unknown
            ++(component.numFailed);
            hasUnknownInstance = true;
          } else {
            logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "child state is illegal", newComponent.state);
          }
          const isFailure = newComponent.state === "failed" || newComponent.state === "unknown";
          if (representativeInstanceRoot === null || (isFailure && !representativeIsFailure)) {
            representativeInstanceRoot = instanceRoot;
            representativeIsFailure = isFailure;
          }
          //Emit component state changed for the PS/foreach component itself
          const ee = eventEmitters.get(this.projectRootDir);
          if (ee) {
            ee.emit("componentStateChanged", component);
          }
        })
        .then(updateComponentJson);
      promises.push(p);
    }
    await Promise.all(promises);
    if (representativeInstanceRoot !== null) {
      await syncComponentStateFrom(this.projectRootDir, representativeInstanceRoot, templateRoot);
    }
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "gather files");

    //gather from all instance dirs even restarting.
    //this process will be done for first time for all instance
    const promiseGather = [];
    for (const paramVec of paramVecGenerator(paramSpace)) {
      const params = paramVec.reduce((p, c)=>{
        p[c.key] = c.value;
        return p;
      }, {});
      const newName = sanitizePath(paramVec.reduce((p, e)=>{
        return `${p}_${e.key}_${e.value}`;
      }, component.name));
      const instanceRoot = path.resolve(this.cwfDir, newName);
      promiseGather.push(gatherFiles(templateRoot, instanceRoot, gatherRecipe, params, logTrace.bind(null, this.projectRootDir, `${this.cwfDir}/${component.name}`)));
    }
    await Promise.all(promiseGather);
    logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "gather files done");
    await this._addNextComponent(component);
    logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "add next component done");
    //unknown takes priority over failed, as in _getState()
    const state = hasUnknownInstance ? "unknown" : component.numFailed > 0 ? "failed" : "finished";
    delete component.initialized;
    delete component.restarting;
    await this._setComponentState(component, state);
    logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "set component state done");
    if (component.deleteLoopInstance) {
      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "remove instance directories");
      const promiseDelete = [];
      for (const paramVec of paramVecGenerator(paramSpace)) {
        const deleteComponentName = sanitizePath(paramVec.reduce((p, e)=>{
          return `${p}_${e.key}_${e.value}`;
        }, component.name));
        const deleteDir = path.resolve(this.cwfDir, deleteComponentName);
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "remove", deleteDir);
        promiseDelete.push(fs.remove(deleteDir));
      }
      await Promise.all(promiseDelete);
    }
  }

  async _viewerHandler(component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_viewerHandler called");
    await this._setComponentState(component, "running");
    const { dir, root: viewerURLRoot } = await createTempd(this.projectRootDir, "viewer");
    const files = await Promise.all(component.files.map((e)=>{
      return getFiletype(e.dst);
    }));
    delete component.files; //component.files is stored in Dispatcher._getInputFiles()
    const rt = await Promise.all(
      files
        .filter((e)=>{
          if (typeof e === "undefined") {
            return false;
          }
          if (viewerSupportedTypes.includes(e.ext)) {
            return e.name;
          }
          logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "unsupported type for viewer", path.basename(e.name));
          return false;
        })
        .map((e)=>{
          return deliverFile(e.name, path.resolve(dir, path.relative(this.projectRootDir, e.name).replace(path.sep, "_")));
        })
    );

    logInfo(this.projectRootDir, `${this.cwfDir}/${component.name}`, "result files are ready in", dir);
    const filename = path.join(dir, filesJsonFilename);
    let filesJson = [];
    try {
      filesJson = await readJsonGreedy(filename);
    } catch (e) {
      if (e.code !== "ENOENT") {
        throw e;
      }
    }
    rt.map((e)=>{
      return {
        componentID: component.ID,
        filename: path.relative(this.projectRootDir, e.src),
        url: path.relative(viewerURLRoot, e.dst)
      };
    }).forEach((e)=>{
      if (!filesJson.includes(e)) {
        filesJson.push(e);
      }
    });
    await writeJsonWrapper(filename, filesJson);
    const ee = eventEmitters.get(this.projectRootDir);
    if (ee) {
      ee.emit("resultFilesReady", dir);
    }
    await this._setComponentState(component, "finished");
  }

  async _bulkjobHandler(component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_bulkjobHandler called");
    const { templateRoot, paramSettings, targetFiles } = await this._getTargetFile(component);
    const paramSpace = await getParamSpacev2(paramSettings.params, templateRoot);

    const bulkNumTotal = getParamSize(paramSpace);
    component.endBulkNumber = bulkNumTotal - 1;
    component.startBulkNumber = 0;
    let countBulkNum = 0;

    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "start paramSpace loop");

    for (const paramVec of paramVecGenerator(paramSpace)) {
      const params = paramVec.reduce((p, c)=>{
        p[c.key] = c.value;
        return p;
      }, {});

      await Promise.all(paramVec.filter((e)=>{
        return e.type === "file";
      }).map((e)=>{
        return e.value;
      })
        .map((e)=>{
          //I dont know it's OK or harmful to disable no-loop-func here
          const src = within(templateRoot, path.resolve(templateRoot, e), "read");
          const dst = within(templateRoot, path.resolve(templateRoot, `${countBulkNum}.${e}`), "write");
          logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "parameter: copy from", src, "to", dst);
          return fs.copy(src, dst);
        }));

      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "rewrite target files");
      await replaceByNunjucksForBulkjob(templateRoot, targetFiles, params, countBulkNum);
      await writeParameterSetFile(templateRoot, targetFiles, params, countBulkNum);
      countBulkNum++;
    }
    return writeComponentJson(this.projectRootDir, templateRoot, component, true);
  }

  async _storageHandler(component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_storageHandler called");
    await this._setComponentState(component, "running");
    const storagePath = component.storagePath;
    const currentDir = this._getComponentDir(component.ID);
    //copy inputFiles from currentDir to storagePath as regular file
    if (component.inputFiles.length > 0) {
      if (isLocal(component)) {
        if (currentDir !== storagePath) {
          //storagePath is required to already exist (componentTypeValidator.js
          //validateStorage rejects the project otherwise), so this must be
          //idempotent - fs.mkdir() throws EEXIST on a path that's already there.
          await fs.ensureDir(storagePath);
          await Promise.all(
            component.inputFiles
              .filter((e)=>{
                return !e.name.endsWith(componentJsonFilename);
              }).map((e)=>{
                within(currentDir, path.join(currentDir, e.name), "read", true);
                within(storagePath, path.join(storagePath, e.name), "read", true);
                return fs.copy(path.join(currentDir, e.name), path.join(storagePath, e.name), {
                  dereference: true
                });
              })
          );
        }
      } else {
        const targetsToCopy = component.inputFiles.map((e)=>{
          return path.join(currentDir, e.name);
        });
        const remotehostID = remoteHost.getID("name", component.host);
        const ssh = getSsh(this.projectRootDir, remotehostID);
        await ssh.send(targetsToCopy, `${remoteShell.plainPlace(storagePath, "The storage path")}/`, ["-vv", ...rsyncExcludeOptionOfWheelSystemFiles]);
      }
    }
    //clean up curentDir
    const contents = await fs.readdir(currentDir);
    const removeTargets = contents.filter((name)=>{
      return !name.endsWith(componentJsonFilename);
    });
    await Promise.all(removeTargets.map((name)=>{
      return fs.remove(path.resolve(currentDir, name));
    }));
    await this._addNextComponent(component);
    await this._setComponentState(component, "finished");
  }

  async _isDisabledSrcComponent(componentID) {
    const srcComponent = await this._getComponent(componentID);
    return srcComponent.disable;
  }

  async _isDisabledSrc(src) {
    const tmp = await Promise.any(src.map(async (e)=>{
      return this._isDisabledSrcComponent(e.srcNode);
    }));
    return tmp;
  }

  async _disabledInputFilesFilter(inputFiles) {
    return Promise.all(inputFiles.map(async (inputFile)=>{
      const result = await this._isDisabledSrc(inputFile.src);
      return !result;
    }));
  }

  async _hpcissHandler(withTar, component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_hpcissHandler called with tar=", withTar);
    await this._setComponentState(component, "running");
    const currentDir = this._getComponentDir(component.ID);

    const targetFilter = await this._disabledInputFilesFilter(component.inputFiles);

    const targetsToCopy = component.inputFiles
      .filter((e, i)=>{
        return targetFilter[i];
      })
      .map((e)=>{
        return path.join(currentDir, e.name);
      });

    if (targetsToCopy.length > 0) {
      const remotehostID = remoteHost.getID("name", component.host);
      const ssh = getSsh(this.projectRootDir, remotehostID);
      const hostinfo = getSshHostinfo(this.projectRootDir, remotehostID);
      const prefix = hostinfo.path ? `-p ${remoteShell.place(hostinfo.path)}` : "";

      const { output, rt } = await ssh.execAndGetOutput(`mktemp -d ${prefix} WHEEL_TMP_XXXXXXXX`);
      if (rt !== 0) {
        throw new Error("create temporary directory on CSGW failed");
      }
      component.remoteTempDir = output[0];
      await ssh.send(targetsToCopy, `${component.remoteTempDir}/`, ["-vv", ...rsyncExcludeOptionOfWheelSystemFiles]);

      const storagePath = component.storagePath;
      const gfarmTargets = [];
      if (withTar) {
        await gfrm(this.projectRootDir, remotehostID, storagePath);
        await gfptarCreate(this.projectRootDir, remotehostID, component.remoteTempDir, storagePath);
        gfarmTargets.push(storagePath);
      } else {
        const lsResults = await ssh.ls(component.remoteTempDir, ["-l"]);
        if (lsResults.length === 1 && lsResults[0].startsWith("-")) {
          const tokens = lsResults[0].split(" ");
          const filename = tokens[tokens.length - 1];
          await gfcp(this.projectRootDir, remotehostID, path.join(component.remoteTempDir, filename), path.join(storagePath, filename), true);
          gfarmTargets.push(path.join(storagePath, filename));
        } else {
          await gfpcopy(this.projectRootDir, remotehostID, component.remoteTempDir, storagePath, true);
          const enabledInputFiles = component.inputFiles.filter((e, i)=>{
            return targetFilter[i];
          });
          for (const f of enabledInputFiles) {
            gfarmTargets.push(path.join(storagePath, f.name));
          }
        }
      }

      const metadata = await gatherComponentMetadata(this.projectRootDir);
      const xml = await componentMetadataToXml(metadata);
      for (const gfarmPath of gfarmTargets) {
        await setGfarmXattr(this.projectRootDir, remotehostID, gfarmPath, "wheel.workflow", xml);
      }

      logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "remove remote temp dir", component.remoteTempDir);
      await ssh.exec(`rm -fr ${remoteShell.place(component.remoteTempDir)}`);
    }

    await this._addNextComponent(component);
    await this._setComponentState(component, "finished");
  }

  async _sourceHandler(component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_sourceHandler called");
    await this._setComponentState(component, "running");
    await this._addNextComponent(component);
    await this._setComponentState(component, "finished");
  }

  async _jumpHandler(label, component) {
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "_jumpHandler called with", label);
    await this._setComponentState(component, "running");
    const childDir = path.resolve(this.cwfDir, component.name);
    this.setEnv(component);
    const condition = await evalCondition(this.projectRootDir, component.condition, childDir, component.env);
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "condition check result=", condition);
    //whether the condition was met (true: the loop was left or went to the next trip), written with
    //the state below. the components left not-started in this trip are told apart by this
    component.conditionResult = Boolean(condition);
    await this._setComponentState(component, "finished");
    if (!condition) {
      await this._addNextComponent(component);
      return;
    }

    this.pendingComponents = [];
    this.currentSearchList = [];
    if (label === "break") {
      await this.pause();
      const state = this._getState();
      this.onDone(state);
      this.emit("break");
    }
    return;
  }

  //true if component is stuck at "stage-out" (its own job already succeeded but the
  //transfer did not complete) and is not currently being retried by this dispatcher
  _isStuckStageOut(component) {
    return component.state === "stage-out" && !this.runningTasks.some((t)=>{
      return t.ID === component.ID;
    });
  }

  _isRunning(component) {
    return this.runningTasks.some((t)=>{
      return t.ID === component.ID;
    });
  }

  /**
   * check if the component will not be run in this run because it is only on the side of an if
   * which was not chosen (directly, or behind such components)
   * @param {object} component - component to be checked
   * @param {Set<string>} visited - IDs of the components already checked (to stop at a cycle)
   * @returns {Promise<boolean>} - true if it is decided that the component will not be run
   */
  async _isDecidedNotToRun(component, visited = new Set()) {
    if (component.state !== "not-started" || visited.has(component.ID)) {
      return false;
    }
    visited.add(component.ID);
    const sources = Array.isArray(component.previous) ? [...component.previous] : [];
    for (const inputFile of component.inputFiles || []) {
      for (const src of inputFile.src) {
        if (src.srcNode !== component.parent) {
          sources.push(src.srcNode);
        }
      }
    }
    let hasNotChosenSource = false;
    for (const ID of new Set(sources)) {
      const source = await this._getComponent(ID);
      if (source.disable) {
        continue;
      }
      if (source.type === "if" && source.state === "finished" && typeof source.conditionResult === "boolean") {
        const chosen = source.conditionResult ? source.next : source.else;
        if (Array.isArray(chosen) && chosen.includes(component.ID)) {
          return false;
        }
        hasNotChosenSource = true;
        continue;
      }
      if (!await this._isDecidedNotToRun(source, visited)) {
        return false;
      }
      hasNotChosenSource = true;
    }
    return hasNotChosenSource;
  }

  async _isReady(component) {
    if (component.type === "source") {
      return true;
    }
    if (component.previous) {
      for (const ID of component.previous) {
        const previous = await this._getComponent(ID);
        if (previous.disable) {
          continue;
        }
        //a previous component on the side of an if which was not chosen will never finish
        if (await this._isDecidedNotToRun(previous)) {
          continue;
        }
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "previous component name =", `${previous.type}(state:${previous.state})`);
        if ((!isFinishedState(previous.state) || this._isRunning(previous)) && previous.type !== "stepjobTask" && !this._isStuckStageOut(previous)) {
          logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "is not ready because", `${this.cwfDir}${previous.name}`, "is not finished");
          return false;
        }
      }
    }
    if (component.inputFiles) {
      for (const inputFile of component.inputFiles) {
        for (const src of inputFile.src) {
          if (src.srcNode === component.parent) {
            continue;
          }
          const previous = await this._getComponent(src.srcNode);
          if (previous.disable) {
            continue;
          }
          //no file comes from a component on the side of an if which was not chosen
          if (await this._isDecidedNotToRun(previous)) {
            continue;
          }
          //note: unlike the "previous" loop above, a predecessor stuck at "stage-out" must NOT
          //be treated as ready here - its job succeeded but the file this component actually
          //needs never arrived, so proceeding would run against missing/stale data
          if ((!isFinishedState(previous.state) || this._isRunning(previous)) && previous.type !== "stepjobTask") {
            logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "is not ready because", inputFile, "from", `${previous.name}(${previous.ID})`, "is not arrived");
            return false;
          }
        }
      }
    }
    return true;
  }

  //find the first inputFile source component that is permanently stuck at "stage-out", if any
  async _findStuckPredecessor(component) {
    for (const inputFile of component.inputFiles || []) {
      for (const src of inputFile.src) {
        if (src.srcNode === component.parent) {
          continue;
        }
        const previous = await this._getComponent(src.srcNode);
        if (previous.disable) {
          continue;
        }
        if (this._isStuckStageOut(previous)) {
          return previous;
        }
      }
    }
    return null;
  }

  _getComponentDir(id) {
    //TODO replace by getRelativeComponentDir(id) which is not yet implemented
    const originalCwfDir = convertPathSep(this.componentPath[this.cwfID]);
    const originalDir = convertPathSep(this.componentPath[id]);
    const relativePath = path.relative(originalCwfDir, originalDir);

    return path.resolve(this.cwfDir, relativePath);
  }

  async _getComponent(id) {
    const componentDir = this._getComponentDir(id);
    const filename = path.resolve(this.cwfDir, componentDir, componentJsonFilename);
    return readJsonGreedy(filename);
  }

  async _setComponentState(component, state) {
    if (this.stoppedExternally) return;
    if (component.state === state) {
      return;
    }
    component.state = state; //update in memory
    const componentDir = this._getComponentDir(component.ID);
    await writeComponentJson(this.projectRootDir, componentDir, component, true);
    const ee = eventEmitters.get(this.projectRootDir);
    //ee is undefined if this component settled after the project was already torn down
    //(e.g. a stale job-status poll or remote command that finished late) - there is no one
    //left to notify, so just skip it (it crashed with eventEmitters undefined).
    if (ee) {
      ee.emit("componentStateChanged", component);
    }
  }

  /**
   * Check non-mandatory inputFiles and warn if any are missing after file staging.
   * Unlike mandatory inputFiles, missing non-mandatory files do not fail the component —
   * a warning is logged and a toast message is sent to the client.
   * @param {object} component - component to check
   * @returns {Promise<void>}
   */
  async _warnMissingInputFiles(component) {
    if (!component.inputFiles) {
      return;
    }
    const componentDir = this._getComponentDir(component.ID);
    //hpciss/hpcisstar have a non-local host (used later by _hpcissHandler for its own
    //gfarm transfer) but _getInputFiles delivers their inputFiles into componentDir
    //(the local WHEEL-server directory), same as a local component - never into the
    //standard remote task working directory checked below. Without this, the check
    //looks in a directory these types never populate and always reports "missing".
    const checkFilesLocally = isLocal(component) || ["hpciss", "hpcisstar"].includes(component.type);
    const remotehostID = checkFilesLocally ? null : remoteHost.getID("name", component.host);
    const ssh = remotehostID ? getSsh(this.projectRootDir, remotehostID) : null;
    const remoteWorkingDir = remotehostID
      ? getRemoteWorkingDir(this.projectRootDir, this.projectStartTime, path.resolve(this.cwfDir, component.name), component)
      : null;

    for (const inputFile of component.inputFiles) {
      if (inputFile.mandatory === true) {
        continue;
      }
      const renderedName = nunjucks.renderString(inputFile.name, this.env);
      let missing = false;
      try {
        if (checkFilesLocally) {
          await fs.stat(path.join(componentDir, renderedName));
        } else {
          const rt = await ssh.exec(`test -e ${remoteShell.place(remoteWorkingDir)}/${remoteShell.word(renderedName)}`, 0, logTrace.bind(null, this.projectRootDir, `${this.cwfDir}/${component.name}`));
          if (rt !== 0) {
            missing = true;
          }
        }
      } catch {
        missing = true;
      }
      if (missing) {
        logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "inputFile not found:", renderedName);
        await _internal.emitAll(this.projectRootDir, "showMessage", `[${component.name}] inputFile not found: ${renderedName}`);
      }
    }
  }

  /**
   * check if all mandatory inputFiles exist on the host (local or remote) after file staging
   * @param {object} component - component to check
   * @returns {Promise<boolean>} - true if all mandatory inputFiles exist, false if any are missing or have a broken symlink
   */
  async _checkMandatoryInputFilesExist(component) {
    if (!component.inputFiles) {
      return true;
    }
    const componentDir = this._getComponentDir(component.ID);
    //see the matching comment in _warnMissingInputFiles - hpciss/hpcisstar receive
    //their inputFiles in componentDir (local), never in the remote working dir below.
    const checkFilesLocally = isLocal(component) || ["hpciss", "hpcisstar"].includes(component.type);
    const remotehostID = checkFilesLocally ? null : remoteHost.getID("name", component.host);
    const ssh = remotehostID ? getSsh(this.projectRootDir, remotehostID) : null;
    const remoteWorkingDir = remotehostID
      ? getRemoteWorkingDir(this.projectRootDir, this.projectStartTime, path.resolve(this.cwfDir, component.name), component)
      : null;

    for (const inputFile of component.inputFiles) {
      if (inputFile.mandatory !== true) {
        continue;
      }
      const renderedName = nunjucks.renderString(inputFile.name, this.env);
      try {
        if (checkFilesLocally) {
          await fs.stat(path.join(componentDir, renderedName));
        } else {
          const rt = await ssh.exec(`test -e ${remoteShell.place(remoteWorkingDir)}/${remoteShell.word(renderedName)}`, 0, logTrace.bind(null, this.projectRootDir, `${this.cwfDir}/${component.name}`));
          if (rt !== 0) {
            logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "mandatory inputFile does not exist on remote:", renderedName);
            return false;
          }
        }
      } catch (e) {
        logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "mandatory inputFile does not exist:", renderedName, e.message);
        return false;
      }
    }
    return true;
  }

  /**
   * Fetch all inputFiles for a component, delivering them from their sources.
   * Non-mandatory transfer failures are logged as warnings and ignored.
   * Mandatory transfer failures cause all remaining transfers to complete before the component is failed.
   * @param {object} component - the component whose inputFiles should be fetched
   * @returns {Promise<object[]>} - array of delivery results from successful transfers
   */
  async _getInputFiles(component) {
    if (component.type === "source") {
      return;
    }
    logDebug(this.projectRootDir, `${this.cwfDir}/${component.name}`, "get InputFiles");
    const promises = [];
    const tmpDeliverRecipes = [];
    for (const inputFile of component.inputFiles) {
      const dstName = nunjucks.renderString(inputFile.name, this.env);
      const mandatory = inputFile.mandatory === true;
      //resolve real src
      for (const src of inputFile.src) {
        const srcComponent = await this._getComponent(src.srcNode);
        if (srcComponent.disable) {
          continue;
        }
        const fromHPCISS = srcComponent.type === "hpciss";
        const fromHPCISStar = srcComponent.type === "hpcisstar";
        const srcRemotehostID = remoteHost.getID("name", srcComponent.host);
        const onSameRemote = await isSameRemoteHost(this.projectRootDir, src.srcNode, component.ID);

        //get files from upper level
        if (src.srcNode === component.parent) {
          const dstRoot = this._getComponentDir(component.ID);
          const srcEntry = srcComponent.inputFiles.find((i)=>{
            if (!(i.name === src.srcName && Object.prototype.hasOwnProperty.call(i, "forwardTo"))) {
              return false;
            }
            const result = i.forwardTo.findIndex((e)=>{
              return e.dstNode === component.ID && e.dstName === inputFile.name;
            });
            return result !== -1;
          });
          if (typeof srcEntry === "undefined") {
            continue;
          }
          for (const e of srcEntry.src) {
            const originalSrcRoot = this._getComponentDir(e.srcNode);
            const srcName = nunjucks.renderString(e.srcName, this.env);
            tmpDeliverRecipes.push({
              dstRoot,
              dstName,
              srcRoot: originalSrcRoot,
              srcName,
              onSameRemote,
              forceCopy: false,
              projectRootDir: this.projectRootDir,
              srcRemotehostID,
              fromHPCISS,
              fromHPCISStar,
              mandatory
            });
          }
        } else if (onSameRemote) {
          const srcIsLocal = isLocal(srcComponent);
          const dstIsLocal = isLocal(component);
          const remotehostID = remoteHost.getID("name", component.host);
          let srcRoot, dstRoot, dstRemotehostID, srcRemotehostIDForRecipe;

          if (srcIsLocal && !dstIsLocal) {
            //Localhost → Remote via shared storage
            dstRemotehostID = remotehostID;
            const dstHostInfo = remoteHost.query("name", component.host);

            //Source: localhost path (should be on shared storage)
            const srcLocalPath = hasStoragePath(srcComponent)
              ? srcComponent.storagePath
              : this._getComponentDir(src.srcNode);

            //Translate localhost path to remote path
            srcRoot = translateSharedPath(
              srcLocalPath,
              dstHostInfo.localSharedPath,
              dstHostInfo.sharedPath
            );

            //Destination: remote working directory
            dstRoot = hasStoragePath(component)
              ? component.storagePath
              : getRemoteWorkingDir(this.projectRootDir, this.projectStartTime,
                  path.resolve(this.cwfDir, component.name), component);

            const srcName = nunjucks.renderString(src.srcName, this.env);
            const srcOutputFile = srcComponent.outputFiles.find((o)=>{
              return o.name === src.srcName;
            });
            const dstEntry = srcOutputFile?.dst.find((d)=>{
              return d.dstNode === component.ID && d.dstName === inputFile.name;
            });
            const forceCopy = hasStoragePath(srcComponent) || (dstEntry?.forceCopy === true);
            tmpDeliverRecipes.push({
              dstRoot,
              dstName,
              srcRoot,
              srcName,
              localToRemoteShared: true,
              forceCopy,
              projectRootDir: this.projectRootDir,
              dstRemotehostID,
              fromHPCISS,
              fromHPCISStar,
              mandatory
            });
          } else if (!srcIsLocal && dstIsLocal) {
            //Remote → Localhost via shared storage
            srcRemotehostIDForRecipe = srcRemotehostID;
            const srcHostInfo = remoteHost.query("name", srcComponent.host);

            //Source: remote working directory path
            const srcRemotePath = hasStoragePath(srcComponent)
              ? srcComponent.storagePath
              : getRemoteWorkingDir(this.projectRootDir, this.projectStartTime,
                  path.resolve(this.cwfDir, srcComponent.name), srcComponent);

            //Translate remote path to localhost path
            srcRoot = translateSharedPath(
              srcRemotePath,
              srcHostInfo.sharedPath,
              srcHostInfo.localSharedPath
            );

            //Destination: localhost component directory or storagePath
            dstRoot = hasStoragePath(component)
              ? component.storagePath
              : this._getComponentDir(component.ID);

            const srcName = nunjucks.renderString(src.srcName, this.env);
            const srcOutputFile = srcComponent.outputFiles.find((o)=>{
              return o.name === src.srcName;
            });
            const dstEntry = srcOutputFile?.dst.find((d)=>{
              return d.dstNode === component.ID && d.dstName === inputFile.name;
            });
            const forceCopy = hasStoragePath(srcComponent) || (dstEntry?.forceCopy === true);
            tmpDeliverRecipes.push({
              dstRoot,
              dstName,
              srcRoot,
              srcName,
              remoteToLocalShared: true,
              forceCopy,
              projectRootDir: this.projectRootDir,
              srcRemotehostID: srcRemotehostIDForRecipe,
              fromHPCISS,
              fromHPCISStar,
              mandatory
            });
          } else {
            //Remote → Remote
            const srcRoot = hasStoragePath(srcComponent) ? srcComponent.storagePath : getRemoteWorkingDir(this.projectRootDir, this.projectStartTime, path.resolve(this.cwfDir, srcComponent.name), component, srcRemotehostID !== remotehostID);
            const dstRoot = hasStoragePath(component) ? component.storagePath : getRemoteWorkingDir(this.projectRootDir, this.projectStartTime, path.resolve(this.cwfDir, component.name), component);
            const srcName = nunjucks.renderString(src.srcName, this.env);
            const srcOutputFile = srcComponent.outputFiles.find((o)=>{
              return o.name === src.srcName;
            });
            const dstEntry = srcOutputFile?.dst.find((d)=>{
              return d.dstNode === component.ID && d.dstName === inputFile.name;
            });
            const forceCopy = hasStoragePath(srcComponent) || (dstEntry?.forceCopy === true);
            tmpDeliverRecipes.push({
              dstRoot,
              dstName,
              srcRoot,
              srcName,
              onSameRemote,
              betweenRemotes: !onSameRemote,
              forceCopy,
              projectRootDir: this.projectRootDir,
              srcRemotehostID,
              dstRemotehostID: remotehostID,
              fromHPCISS,
              fromHPCISStar,
              mandatory
            });
          }
        } else if (!isLocal(srcComponent) && !["task", "stepjobTask", "bulkjobtask", "hpciss", "hpcisstar"].includes(srcComponent.type)) {
          //memo1: taskコンポーネントのoutputFileは一旦ダウンロードされるためlocal to localでsymlinkを貼るだけでよいので除外している
          //memo2: この方法だと、接続先が複数あるエントリは複数回rsyncを実行することになるため将来的には全てtaskコンポーネントと同じ方式にする必要がある

          const srcRoot = hasStoragePath(srcComponent) ? srcComponent.storagePath : getRemoteWorkingDir(this.projectRootDir, this.projectStartTime, path.resolve(this.cwfDir, srcComponent.name), component);
          const dstRoot = hasStoragePath(component) ? component.storagePath : this._getComponentDir(component.ID);
          const srcName = nunjucks.renderString(src.srcName, this.env);
          tmpDeliverRecipes.push({
            dstRoot,
            dstName,
            srcRoot,
            srcName,
            remoteToLocal: true,
            projectRootDir: this.projectRootDir,
            srcRemotehostID,
            fromHPCISS,
            fromHPCISStar,
            mandatory
          });
        } else {
          //deliver files under component directory even if destination component is storage
          //in storageHandler, files under component directory will be copied to storagePath (avoid to store symlink in storagePath)
          //HPCISS and HPCISStar component are treated as same way
          const dstRoot = this._getComponentDir(component.ID);
          promises.push(
            this._getComponent(src.srcNode)
              .then((srcComponent)=>{
                const srcEntry = srcComponent.outputFiles.find((outputFile)=>{
                  return outputFile.name === src.srcName;
                });
                if (typeof srcEntry === "undefined") {
                  return;
                }
                //get files from lower level component
                if (Object.prototype.hasOwnProperty.call(srcEntry, "origin")) {
                  for (const e of srcEntry.origin) {
                    //projects edited with an older WHEEL may still have IDs of removed components here
                    if (typeof this.componentPath[e.srcNode] === "undefined") {
                      getLogger(this.projectRootDir).warn(`${srcComponent.name}: ${e.srcNode} in outputFiles[].origin is not found in this project. ignored`);
                      continue;
                    }
                    const srcName = nunjucks.renderString(e.srcName, this.env);
                    const originalSrcRoot = this._getComponentDir(e.srcNode);
                    tmpDeliverRecipes.push({
                      dstRoot,
                      dstName,
                      srcRoot: originalSrcRoot,
                      srcName,
                      forceCopy: false,
                      onSameRemote,
                      projectRootDir: this.projectRootDir,
                      srcRemotehostID,
                      fromHPCISS,
                      fromHPCISStar,
                      mandatory
                    });
                  }
                } else {
                  const srcName = nunjucks.renderString(src.srcName, this.env);
                  const srcOutputFile2 = srcComponent.outputFiles.find((o)=>{
                    return o.name === src.srcName;
                  });
                  const dstEntry2 = srcOutputFile2?.dst.find((d)=>{
                    return d.dstNode === component.ID && d.dstName === inputFile.name;
                  });
                  const forceCopy = hasStoragePath(srcComponent) || (dstEntry2?.forceCopy === true);
                  const srcRoot = hasStoragePath(srcComponent) ? srcComponent.storagePath : this._getComponentDir(src.srcNode);
                  tmpDeliverRecipes.push({
                    dstRoot,
                    dstName,
                    srcRoot,
                    srcName,
                    forceCopy,
                    onSameRemote,
                    projectRootDir: this.projectRootDir,
                    srcRemotehostID,
                    fromHPCISS,
                    fromHPCISStar,
                    mandatory
                  });
                }
              })
          );
        }
      }
    }
    await Promise.all(promises);
    const deliverRecipes = [];
    for (const recipe of tmpDeliverRecipes) {
      const existingIdx = deliverRecipes.findIndex((e)=>{
        return e.dstRoot === recipe.dstRoot
          && e.dstName === recipe.dstName
          && e.srcRoot === recipe.srcRoot
          && e.srcName === recipe.srcName;
      });
      if (existingIdx === -1) {
        deliverRecipes.push(recipe);
      } else if (recipe.mandatory) {
        //if any source marks this transfer as mandatory, keep it mandatory
        deliverRecipes[existingIdx].mandatory = true;
      }
    }

    //actual deliver file process
    const p2 = [];
    const localDeliveries = [];
    for (const recipe of deliverRecipes) {
      if (recipe.fromHPCISS || recipe.fromHPCISStar) {
        p2.push({ promise: deliverFilesFromHPCISS(recipe, this.projectRootDir), mandatory: recipe.mandatory });
      } else if (recipe.onSameRemote) {
        p2.push({ promise: deliverFilesOnRemote(recipe), mandatory: recipe.mandatory });
      } else if (recipe.betweenRemotes) {
        p2.push({ promise: deliverFilesBetweenRemotes(recipe), mandatory: recipe.mandatory });
      } else if (recipe.localToRemoteShared) {
        p2.push({ promise: deliverFilesLocalToRemoteShared(recipe), mandatory: recipe.mandatory });
      } else if (recipe.remoteToLocalShared) {
        p2.push({ promise: deliverFilesRemoteToLocalShared(recipe), mandatory: recipe.mandatory });
      } else if (recipe.remoteToLocal) {
        p2.push({ promise: deliverFilesFromRemote(recipe), mandatory: recipe.mandatory });
      } else {
        const srces = await glob(recipe.srcName, { cwd: recipe.srcRoot });
        const hasGlob = hasMagic(recipe.srcName);
        for (const srcFile of srces) {
          if (srcFile === "cmp.wheel.json") {
            continue;
          }
          const oldPath = path.resolve(recipe.srcRoot, srcFile);
          let newPath = path.resolve(recipe.dstRoot, recipe.dstName);
          //dst is regard as directory if srcName has glob pattern or dstName ends with path separator
          //if newPath is existing Directory, src will also be copied under newPath directory
          if (hasGlob || recipe.dstName.endsWith(path.posix.sep) || recipe.dstName.endsWith(path.win32.sep)) {
            newPath = path.resolve(newPath, srcFile);
          }
          localDeliveries.push({ src: oldPath, dst: newPath, recipe, mandatory: recipe.mandatory });
        }
      }
    }
    //a directory delivered as a link must not get the files delivered under it by another recipe,
    //or they are written into the directory of the upstream component
    const { dirs, deliveries } = await splitNestedDeliveries(localDeliveries, [componentJsonFilename]);
    for (const dir of dirs) {
      //makeRealDir removes what is there. Outside of the component it may not; deliverJobFile then refuses the files
      const isAllowed = localDeliveries.some(({ recipe })=>{
        return mayReplace(recipe.dstRoot, dir);
      });
      if (isAllowed) {
        await makeRealDir(dir);
      }
    }
    for (const e of deliveries) {
      //found in a directory that was split, not named by anyone
      if (!localDeliveries.includes(e) && isReservedName(path.basename(e.dst))) {
        logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "not delivered with the rest of its directory:", e.src);
        continue;
      }
      p2.push({ promise: deliverJobFile(deliverFile, this.projectRootDir, e.recipe, e.src, e.dst), mandatory: e.mandatory });
    }
    const settled = await Promise.allSettled(p2.map((e)=>{
      return e.promise;
    }));
    const results = [];
    const mandatoryErrors = [];
    for (const [i, outcome] of settled.entries()) {
      if (outcome.status === "fulfilled") {
        logTrace(this.projectRootDir, `${this.cwfDir}/${component.name}`, "make", outcome.value.type, "from ", outcome.value.src, "to", outcome.value.dst);
        results.push(outcome.value);
      } else if (p2[i].mandatory || outcome.reason?.code === "OUTSIDE_COMPONENT") {
        logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "mandatory inputFile transfer failed:", outcome.reason);
        mandatoryErrors.push(outcome.reason);
      } else {
        logWarn(this.projectRootDir, `${this.cwfDir}/${component.name}`, "non-mandatory inputFile transfer failed (ignored):", outcome.reason);
      }
    }
    if (mandatoryErrors.length > 0) {
      throw new Error(`mandatory inputFile transfer failed: ${mandatoryErrors.map((e)=>{
        return e.message;
      }).join(", ")}`);
    }
    if (component.type === "viewer") {
      component.files = results;
    }
    return results;
  }

  _cmdFactory(type) {
    let cmd = ()=>{};
    switch (type.toLowerCase()) {
      case "task":
        cmd = this._dispatchTask;
        break;
      case "stepjobtask":
        cmd = this._dispatchTask;
        break;
      case "bulkjobtask":
        cmd = this._dispatchTask;
        break;
      case "if":
        cmd = this._checkIf;
        break;
      case "for":
        cmd = this._loopHandler.bind(this, forGetNextIndex, getPrevIndex, forIsFinished, forTripCount, keepLoopInstance);
        break;
      case "while":
        cmd = this._loopHandler.bind(this, whileGetNextIndex, getPrevIndex, whileIsFinished.bind(null, this.cwfDir, this.projectRootDir), null, keepLoopInstance);
        break;
      case "foreach":
        cmd = this._loopHandler.bind(this, foreachGetNextIndex, foreachGetPrevIndex, foreachIsFinished, foreachTripCount, foreachKeepLoopInstance);
        break;
      case "workflow":
        cmd = this._delegate;
        break;
      case "stepjob":
        cmd = this._delegate;
        break;
      case "parameterstudy":
        cmd = this._PSHandler;
        break;
      case "viewer":
        cmd = this._viewerHandler;
        break;
      case "storage":
        cmd = this._storageHandler;
        break;
      case "source":
        cmd = this._sourceHandler;
        break;
      case "break":
        cmd = this._jumpHandler.bind(this, "break");
        break;
      case "continue":
        cmd = this._jumpHandler.bind(this, "continue");
        break;
      case "hpciss":
        cmd = this._hpcissHandler.bind(this, false);
        break;
      case "hpcisstar":
        cmd = this._hpcissHandler.bind(this, true);
        break;
      default:
        logError(this.projectRootDir, this.cwfDir, "illegal type specified", type);
    }
    return cmd;
  }
}

export default Dispatcher;
export {
  replaceByNunjucksForBulkjob,
  writeParameterSetFile,
  addGatherFilesToRemoteTasks
};
