/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Tell the server which component this person is editing.
 *
 * WHEEL keeps the property panel's input in store.copySelectedComponent and saves it when the
 * panel closes or another component is selected. This module watches that copy:
 *   - first unsaved input: ask the server to hold the component, so that AI changes wait
 *   - every input: extend the hold; input undone, saved or cancelled: end it
 *   - saving: send only the changed fields and the values they started from. A refused save is
 *     kept in editHold.failed until the person decides (editHoldDialog.vue)
 */
import { reactive, toRaw } from "vue";
import SIO from "./socketIOWrapper.js";

/**Shared with editHoldCue.vue and editHoldDialog.vue */
export const editHold = reactive({
  id: null, //component with unsaved input on this screen
  status: null, //null, "asking", "held" or "ended" (time limit)
  others: [], //components being edited on other screens
  failed: [] //saves the server refused
});

//links, files, position and state are not saved by the panel
const RESERVED = ["ID", "type", "parent", "state", "pos", "previous", "next", "else", "inputFiles", "outputFiles", "descendants"];
const RENEW_MS = 2000;
const same = (a, b)=>{
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
};
const clone = (v)=>{
  return JSON.parse(JSON.stringify(v ?? null));
};
const ignore = ()=>{};

const emit = SIO.emitGlobal;
const pending = new Map(); //saves without an answer yet
let store = null;
let stopWatching = null;
let base = null; //the component as it was when the input started
let lastInput = "";
let lastRenewed = 0;
let wasHeld = false;
let enabled = false;
let supported = false; //the server has said that it knows savePersonEdit
let ticket = 0; //the latest request for a hold
let lastKey = 0;

/**changed fields: { values: what the person entered, base: what was there } */
function changes(copy) {
  const keys = Object.keys(copy).filter((key)=>{
    return !RESERVED.includes(key) && !same(copy[key], base[key]);
  });
  const pick = (from)=>{
    return Object.fromEntries(keys.map((key)=>{
      return [key, clone(from[key])];
    }));
  };
  return { values: pick(copy), base: pick(base), count: keys.length };
}

/**Changes saved elsewhere: take them over in the fields this person has not touched. */
function absorb(selected, copy) {
  for (const key of new Set([...Object.keys(selected), ...Object.keys(base)])) {
    if (RESERVED.includes(key) || same(selected[key], base[key]))
      continue;
    if (same(copy[key], base[key]))
      copy[key] = clone(selected[key]);
    if (same(copy[key], selected[key]))
      base[key] = clone(selected[key]);
  }
}

function forget() {
  editHold.id = null;
  editHold.status = null;
  wasHeld = false;
  lastInput = "";
  ticket++;
}

function release() {
  const { id } = editHold;
  if (id === null)
    return;
  forget();
  if (enabled)
    emit("releaseComponentHold", id, ignore);
}

/**Put the saved values back into the panel. */
export function cancelEdit() {
  const { selectedComponent: selected } = store.state;
  release();
  if (selected)
    store.commit("copySelectedComponent", structuredClone(toRaw(selected)));
}

function heldElsewhere(id) {
  if (!editHold.others.includes(id))
    editHold.others.push(id);
  const { copySelectedComponent: copy } = store.state;
  if (copy?.ID === id && wasHeld) {
    //long input that outlived its hold: never drop it silently
    const { values, base: started } = changes(copy);
    editHold.failed.push({ key: ++lastKey, id, name: base.name, values, base: started, code: "EDIT_IN_PROGRESS" });
  } else {
    store.dispatch("showSnackbar", { message: "ほかの画面で編集が始まったため、入力を取り消しました。", timeout: 6000 });
  }
  cancelEdit();
}

function ask(id) {
  const mine = ++ticket;
  editHold.status = "asking";
  emit("holdComponent", id, (reply)=>{
    if (mine !== ticket) {
      if (reply?.held && editHold.id !== id)
        emit("releaseComponentHold", id, ignore);
      return;
    }
    lastRenewed = Date.now();
    if (reply?.held) {
      wasHeld = true;
      editHold.status = "held";
    } else if (reply?.code === "EDIT_IN_PROGRESS") {
      heldElsewhere(id);
    } else {
      editHold.status = null;
    }
  });
}

function onInput(id) {
  if (!enabled)
    return;
  if (editHold.status === "held") {
    if (Date.now() - lastRenewed < RENEW_MS)
      return;
    lastRenewed = Date.now();
    emit("renewComponentHold", id, (reply)=>{
      if (!reply?.held && editHold.id === id && editHold.status === "held")
        ask(id);
    });
  } else if (editHold.status !== "asking") {
    ask(id);
  }
}

function check() {
  const { selectedComponent: selected, copySelectedComponent: copy } = store.state;
  if (!selected || !copy || selected.ID !== copy.ID) {
    release();
    base = null;
    return;
  }
  if (base?.ID !== copy.ID) {
    release();
    base = clone(selected);
  }
  absorb(selected, copy);
  const { values, count } = changes(copy);
  if (count === 0)
    return release();
  const input = JSON.stringify(values);
  if (input === lastInput)
    return;
  lastInput = input;
  editHold.id = copy.ID;
  onInput(copy.ID);
}

function send(save) {
  pending.set(save.key, save);
  if (!SIO.isConnected())
    return; //sent again on "connect"
  const { id, values, base: started, overwrite } = save;
  emit("savePersonEdit", { id, values, base: started, overwrite }, (reply)=>{
    if (!pending.delete(save.key) || reply?.ok)
      return;
    editHold.failed.push({ ...save, code: reply?.code, message: reply?.message, current: reply?.current });
  });
}

/**The person's decision about a refused save. overwrite: replace what somebody else saved. */
export function saveAgain(save, overwrite = false) {
  dropSave(save);
  send({ key: ++lastKey, id: save.id, name: save.name, values: toRaw(save.values), base: toRaw(save.base), overwrite });
}
export function dropSave(save) {
  editHold.failed = editHold.failed.filter(({ key })=>{
    return key !== save.key;
  });
}

/**WHEEL's store is about to save the panel. true: sent from here instead. */
function takeSave(id) {
  const { copySelectedComponent: copy } = store.state;
  if (copy?.ID !== id)
    return false; //e.g. the cleanup setting of the whole project
  if (!supported) { //a WHEEL server without our part, such as the mock server of WHEEL's own tests
    forget();
    base = null;
    return false;
  }
  check();
  const { values, base: started, count } = changes(copy);
  forget(); //the server ends the hold together with the save
  if (count > 0)
    send({ key: ++lastKey, id, name: started.name ?? copy.name, values, base: started });
  base = null;
  return true;
}

//----- the text editor: AI changes of the component wait while the person types
const fileInput = new Map(); //folder of the file -> time of the last message
/**Input in a file of this folder. */
export function fileEdited(dirname) {
  if (!enabled || Date.now() - (fileInput.get(dirname) ?? -Infinity) < RENEW_MS)
    return;
  fileInput.set(dirname, Date.now());
  emit("holdFileEdit", dirname, ignore);
}

/**No file of this folder is open any more. */
export function fileEditEnded(dirname) {
  if (fileInput.delete(dirname) && enabled)
    emit("releaseFileEdit", dirname, ignore);
}

function askOthers() {
  emit("getComponentHolds", null, (reply)=>{
    supported ||= typeof reply?.seconds === "number";
    enabled = reply?.seconds > 0;
    editHold.others = reply?.held ?? [];
    if (editHold.id !== null)
      onInput(editHold.id);
  });
}

//the one way out of the store for a save of the panel; everything else passes unchanged
SIO.emitGlobal = (event, ...args)=>{
  if (event === "updateComponent" && stopWatching && takeSave(args[1]))
    return;
  emit(event, ...args);
};

window.addEventListener("beforeunload", (event)=>{
  if (pending.size > 0 || editHold.failed.length > 0)
    event.preventDefault();
});

/**
 * Called by Workflow.vue once its socket exists.
 * @param {object} vuexStore - WHEEL's store
 * @param {Function} on - registers a socket listener and removes it when the screen is left
 */
export function startEditHold(vuexStore, on) {
  stopWatching?.();
  stopWatching = null;
  store = vuexStore;
  forget();
  base = null;
  stopWatching = store.watch((state)=>{
    return [state.selectedComponent, state.copySelectedComponent];
  }, check, { deep: true });
  on("componentHold", ({ component, held })=>{
    editHold.others = editHold.others.filter((id)=>{
      return id !== component;
    });
    if (held)
      editHold.others.push(component);
  });
  on("componentHoldEnded", ({ component })=>{
    if (editHold.id === component)
      editHold.status = "ended";
  });
  on("disconnect", ()=>{
    fileInput.clear();
    editHold.others = [];
    if (editHold.id !== null)
      editHold.status = null;
  });
  on("connect", ()=>{
    askOthers();

    for (const save of [...pending.values()])
      send(save);
  });
  if (SIO.isConnected())
    askOthers();
}
