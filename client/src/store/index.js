/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import { toRaw } from "vue";
import Vuex from "vuex";
import Debug from "debug";
const debug = Debug("wheel:vuex");
import { diff } from "just-diff";
import SIO from "../lib/socketIOWrapper.js";
const logger = (store)=>{
  store.subscribe((mutation)=>{
    const { type, payload } = mutation;
    debug(`${type} set to`, payload);
  });
};
//timer which closes the snackbar message shown for a limited time
let snackbarTimer = null;

/**
 * cancel the timer of the snackbar message shown for a limited time
 * (a new message or closing the snackbar must not be closed by the timer of the previous message)
 */
function clearSnackbarTimer() {
  if (snackbarTimer !== null) {
    clearTimeout(snackbarTimer);
    snackbarTimer = null;
  }
}
const simpleMutation = (type, state, payload)=>{
  state[type] = payload;
};
const mutationFactory = (types)=>{
  return types.reduce((a, c)=>{
    a[c] = simpleMutation.bind(null, c);
    return a;
  }, {});
};

/**
 * @typedef state
 * @property {object} currentComponent  - parent component of displayed boxes this is set by componentGraph or componentTree
 * @property {object} selectedComponent - component which is editing in property window and text editor. this is set by clicking in componentGraph
 * @property {object} copySelectedComponent - copy of selectedComponent at the slected moment
 * @property { string } projectRootDir - absolute path of project's root directory
 * @property { string } rootComponentID - root workflow component's ID
 * @property { string } projectState - project's satate. this value is never changed from client-side
 * @property {object} componentTree - component tree. this value is never changed from client-side
 * @property {object} componentPath - ID-compoentPath reverse map in projectJSON this value is never changed from client-side
 * @property { string } selectedFile - selected file in fileBrowser component
 * @property { string } selectedText - selected text in editor component (pass to parameter editor from tab editor)
 * @property {object} remoteHost - remoteHost JSON
 * @property {object} jobScheduler - jobScheduler JSON
 * @property {boolean} waitingProjectJson - flag for loading projectJson data
 * @property {boolean} waitingWorkflow - flag for loading Worgflow data for graph component
 * @property {boolean} waitingFile - flag for loading file data for rapid
 * @property {boolean} waitingSave - flag for waiting save (=commit)
 * @property {boolean} waitingEnv  - flag for loading environment variable data
 * @property {boolean} waitingDownload  - flag for prepareing download file
 * @property { number } canvasWidth - width of canvas in component graph
 * @property { number } canvasHeight - width of canvas in component graph
 * @property { string[] } scriptCandidates - filenames directly under selected component directory
 * @property {boolean} openSnackbar - flag to show snackbar message
 * @property { string } snackbarMessage - message on snackbar
 * @property {boolean} openDialog - flag to show global dialog
 * @property {object} dialogContent - dialog's content
 * @property {boolean} readOnly - project wide read-only flag
 * @property {string} cleaningComponentID - ID of the component currently being "clean"-ed; while set, the next matching workflow update always overwrites local edits instead of being merged
 */
const state = {
  currentComponent: null,
  selectedComponent: null,
  copySelectedComponent: null,
  copyInfo: null,
  projectState: null,
  projectRootDir: null,
  rootComponentID: null,
  componentTree: null,
  componentPath: null,
  selectedFile: null,
  selectedText: null,
  remoteHost: null,
  jobScheduler: null,
  waitingProjectJson: false,
  waitingWorkflow: false,
  waitingFile: false,
  waitingSave: false,
  waitingEnv: false,
  waitingDownload: false,
  canvasWidth: null,
  canvasHeight: null,
  scriptCandidates: [],
  openSnackbar: false,
  snackbarMessage: "",
  snackbarTimeout: -1,
  snackbarQueue: [],
  openDialog: false,
  dialogContent: null,
  dialogQueue: [],
  readOnly: false,
  isComponentDragging: false,
  currentZoom: 1,
  currentPan: { x: 0, y: 0 },
  textEditorDialog: false,
  pendingNavigation: null,
  cleaningComponentID: null
};

const mutations = mutationFactory(Object.keys(state));

export default new Vuex.Store({
  state,
  mutations,
  actions: {
    openTextEditor: (context)=>{
      context.commit("textEditorDialog", true);
    },
    pasteComponent: (context, payload)=>{
      const { callback, pos } = payload || {};
      const { copyInfo, currentComponent } = context.state;

      //Check if cutting and pasting to the same parent
      if (copyInfo && copyInfo.type === "cut" && copyInfo.parentID === currentComponent.ID) {
        context.dispatch("showSnackbar", { message: "paste to same parent is not allowed", timeout: 2000 });
        context.commit("copyInfo", null);
        return;
      }

      SIO.emitGlobal("pasteComponent", context.state.projectRootDir, copyInfo, currentComponent.ID, pos, callback || (()=>{}));
      context.commit("copyInfo", null);
    },
    selectedComponent: (context, payload)=>{
      const { selectedComponent: selected,
        copySelectedComponent: copied,
        projectRootDir,
        currentComponent } = context.state;
      //Only send updateComponent when switching to a different component or closing (payload===null).
      //Do NOT send it for same-component workflow events to prevent cascade overwrites:
      //e.g., when the user types chars rapidly, each renameOutputFile call triggers a workflow event
      //which would call this action with the same component ID. Without this guard, each such call
      //would send updateComponent with an intermediate copySelectedComponent value, potentially
      //overwriting the final renameOutputFile result on the server.
      const isSameComponent = copied !== null && payload !== null && copied.ID === payload.ID;
      if (!isSameComponent && copied !== null && selected !== null) {
        const difference = diff(selected, copied);
        const changedProps = difference.filter((e)=>{
          return !["pos", "outputFiles", "inputFiles"].includes(e.path[0]);
        });
        if (changedProps.length > 0) {
          //Use server's outputFiles/inputFiles to prevent data corruption
          const sendPayload = { ...toRaw(copied), outputFiles: toRaw(selected).outputFiles, inputFiles: toRaw(selected).inputFiles };
          SIO.emitGlobal("updateComponent", projectRootDir, copied.ID, sendPayload, currentComponent.ID, SIO.generalCallback);
        }
      }
      if (payload === null) {
        context.commit("selectedComponent", null);
        context.commit("copySelectedComponent", null);
        return;
      }

      context.commit("selectedComponent", payload);
      //When switching to a different component, always reset the working copy.
      //When the same component is updated by an incoming workflow event,
      //only update the working copy if the user has no in-progress edits.
      //This prevents stale copySelectedComponent from diverging from selectedComponent
      //and causing spurious updateComponent calls when subsequent workflow events arrive.
      if (isSameComponent) {
        //A "clean" operation explicitly means "discard my local edits" - the
        //incoming payload must always win here, even though it looks just
        //like any other same-component workflow event to this guard.
        const isCleanedUpdate = context.state.cleaningComponentID === payload.ID;
        const hasEdits = !isCleanedUpdate && selected !== null && diff(selected, copied).some((e)=>{
          return !["pos", "outputFiles", "inputFiles"].includes(e.path[0]);
        });
        if (!hasEdits) {
          context.commit("copySelectedComponent", structuredClone(toRaw(payload)));
        } else {
          //Keep user's edits but sync outputFiles/inputFiles with server's latest value
          const updatedCopy = structuredClone(toRaw(copied));
          if (payload.outputFiles !== undefined) {
            updatedCopy.outputFiles = structuredClone(toRaw(payload.outputFiles));
          }
          if (payload.inputFiles !== undefined) {
            updatedCopy.inputFiles = structuredClone(toRaw(payload.inputFiles));
          }
          context.commit("copySelectedComponent", updatedCopy);
        }
        if (isCleanedUpdate) {
          context.commit("cleaningComponentID", null);
        }
      } else {
        context.commit("copySelectedComponent", structuredClone(toRaw(payload)));
      }
    },
    showSnackbar: (context, payload)=>{
      if (typeof payload === "string") {
        context.state.snackbarQueue.push({ message: payload, timeout: -1 });
      } else {
        context.state.snackbarQueue.push(payload);
      }
      if (context.state.snackbarQueue.length === 0) {
        return;
      }
      const { message, timeout } = context.state.snackbarQueue.shift();
      //the new message replaces the current one, so the current one's timer must not close it
      //(an error just after the start of a run disappeared in about 3 seconds)
      clearSnackbarTimer();
      //v-snackbar's timeout is not working at this moment
      //so we add folloing workaround
      if (timeout > 0) {
        snackbarTimer = setTimeout(()=>{
          snackbarTimer = null;
          context.commit("snackbarMessage", "");
          context.commit("openSnackbar", false);
          if (context.state.snackbarQueue.length > 0) {
            context.dispatch("showSnackbar");
          }
        },
        timeout);
      }
      context.commit("snackbarMessage", message);
      context.commit("snackbarTimeout", timeout);
      context.commit("openSnackbar", true);
    },
    closeSnackbar: (context)=>{
      clearSnackbarTimer();
      context.commit("snackbarMessage", "");
      context.commit("openSnackbar", false);
      if (context.state.snackbarQueue.length > 0) {
        context.dispatch("showSnackbar");
      }
    },

    /**
     * Clear all pending snackbar messages from the queue and dismiss any currently visible toast.
     * @param {object} context - Vuex action context
     */
    clearSnackbarQueue: (context)=>{
      clearSnackbarTimer();
      context.state.snackbarQueue.splice(0);
      context.commit("snackbarMessage", "");
      context.commit("openSnackbar", false);
    },
    showDialog: (context, payload)=>{
      //ignore if dialog is already opend
      //we have to use dialog queue for this case
      if (context.state.openDialog) {
        return;
      }
      context.commit("dialogContent", payload);
      context.commit("openDialog", true);
    },
    closeDialog: (context)=>{
      context.commit("dialogContent", null);
      context.commit("openDialog", false);
    }
  },
  getters: {
    copiedComponentID: (state)=>{
      return state.copyInfo?.type === "copy" ? state.copyInfo.ID : null;
    },
    cutComponentID: (state)=>{
      return state.copyInfo?.type === "cut" ? state.copyInfo.ID : null;
    },
    //get selected component's absolute path on server
    selectedComponentAbsPath: (state, getters)=>{
      if (state.selectedComponent === null || typeof state.selectedComponent.ID === "undefined") {
        return state.projectRootDir;
      }
      const relativePath = state.componentPath[state.selectedComponent.ID];
      //remove "./" or "/" at the begining of line
      let numRemove = 0;
      if (/^\.\//.test(relativePath)) {
        numRemove = 2;
      } else if (relativePath.startsWith("/")) {
        numRemove = 1;
      }
      return `${state.projectRootDir}${getters.pathSep}${relativePath.slice(numRemove)}`;
    },
    //get current component's absolute path on server
    currentComponentAbsPath: (state, getters)=>{
      if (state.currentComponent.ID === state.rootComponentID) {
        return state.projectRootDir;
      }
      const relativePath = state.componentPath[state.currentComponent.ID];
      return `${state.projectRootDir}${getters.pathSep}${relativePath.slice(1)}`;
    },
    //flag to show loading screen
    waiting: (state)=>{
      return state.waitingProjectJson || state.waitingWorkflow || state.waitingFile || state.waitingSave || state.waitingEnv || state.waitingDownload;
    },
    pathSep: (state)=>{
      return typeof state.projectRootDir === "string" && state.projectRootDir[0] !== "/" ? "\\" : "/";
    },
    canRun: (state)=>{
      return ["not-started", "paused"].includes(state.projectState);
    },
    running: (state)=>{
      return state.projectState === "running";
    }
  },
  modules: {
  },
  plugins: [logger]
});
