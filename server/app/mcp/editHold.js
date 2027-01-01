/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Protect what a person is editing while an AI agent works on the same project.
 *
 * While a person has unsaved input in a component's property panel, that component is held:
 * an MCP change that touches it is refused with EDIT_IN_PROGRESS, or waits when the caller asks.
 * The hold ends on save, cancel, close and disconnect, and WHEEL_EDIT_HOLD_SECONDS (default 30,
 * 0 = no holds) after the last input. Everything lives in this one server process.
 *
 * Input in the text editor holds the component of the file in the same way (fileEdits), but only
 * against agents and against deleting it on another screen: two people could always open files of one component.
 *
 * Holds only keep others away. What protects a person's save is savePersonEdit: the browser
 * sends only the fields the person changed, with the values they started from, and a field that
 * somebody else changed meanwhile is reported back instead of being overwritten.
 */
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { projectList } from "../db/db.js";
import { getSio } from "../core/global.js";
import { getProjectJson, clearImportNotChangedFlag } from "../core/projectJsonFileOperator.js";
import { getComponentDir, readComponentJsonByID } from "../core/componentJsonIO.js";
import { updateComponent } from "../core/updateComponent.js";
import { enqueueProjectOperation } from "../handlers/workflowEditor.js";
import { flushPendingSaves } from "../handlers/rapid.js";
import { sendWorkflow, sendProjectJson, sendComponentTree } from "../handlers/senders.js";
import { assertEditable } from "./editable.js";
import { currentSocket } from "./changeNotice.js";
import { assertRevision, bumpRevision, changesSince, getRevision, guardQueuedEdit } from "./revision.js";
import { EditLeases } from "./collab_core/editLeases.js";

const RETRY_SECONDS = 5;
//an MCP client gives up after 60 seconds by default
export const MAX_WAIT_S = 50;

function readSeconds(text = "30") {
  const value = Number(text);
  if (!/^\d+$/.test(text) || (value !== 0 && (value < 5 || value > 3600))) {
    throw new Error("WHEEL_EDIT_HOLD_SECONDS must be 0 or 5 to 3600");
  }
  return value;
}
const seconds = readSeconds(process.env.WHEEL_EDIT_HOLD_SECONDS);
const holds = seconds > 0 ? new EditLeases({ ttl: seconds * 1000 }) : null;
const projectOf = (root)=>{
  return projectList.getAll().find((row)=>{
    return row.path === root;
  })?.id;
};

//----- waiting for the end of a hold
const waiters = new Set();
function wake() {
  for (const resolve of [...waiters])
    resolve();
}
export function nextHoldEnd(ms, signal) {
  return new Promise((resolve)=>{
    const done = ()=>{
      //eslint-disable-next-line no-use-before-define -- runs only after it is defined
      clearTimeout(timer);
      waiters.delete(done);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    waiters.add(done);
    signal?.addEventListener("abort", done);
  });
}

//----- open screens
/**@param {import("socket.io").Socket} socket - the holder, who knows already */
function announce(socket, root, component, held) {
  getSio()?.to(root)
    .except(socket.id)
    .emit("componentHold", { component, held });
}

class Holder {
  constructor(socket, root) {
    Object.assign(this, { socket, root, lease: null, component: null, timer: null });
  }

  watchExpiry() {
    clearTimeout(this.timer);
    this.timer = setTimeout(()=>{
      const { component } = this;
      this.end();
      this.socket.emit("componentHoldEnded", { component });
    }, seconds * 1000 + 50);
    this.timer.unref();
  }

  begin(project, component) {
    if (this.component === component && this.renew())
      return true;
    this.end();
    const { lease } = holds.acquire(this, project, component);
    if (!lease)
      return false;
    Object.assign(this, { lease, component });
    this.watchExpiry();
    announce(this.socket, this.root, component, true);
    return true;
  }

  renew() {
    if (this.lease === null || !holds.renew(this, this.lease))
      return false;
    this.watchExpiry();
    return true;
  }

  end(component = this.component) {
    if (this.component === null || component !== this.component)
      return;
    clearTimeout(this.timer);
    holds.disconnect(this);
    Object.assign(this, { lease: null, component: null });
    announce(this.socket, this.root, component, false);
    wake();
  }
}

//----- input in the text editor: one entry for each screen and component
const fileEdits = new Map();

function endFileEdit(key) {
  clearTimeout(fileEdits.get(key)?.timer);
  if (fileEdits.delete(key))
    wake();
}
function beginFileEdit(socket, project, component) {
  const key = `${socket.id} ${component}`;
  clearTimeout(fileEdits.get(key)?.timer);
  const timer = setTimeout(()=>{
    endFileEdit(key);
  }, seconds * 1000);
  timer.unref();
  fileEdits.set(key, { owner: { socket }, project, component, until: performance.now() + seconds * 1000, timer });
}
function endFileEdits(socket, component) {
  for (const [key, entry] of [...fileEdits]) {
    if (entry.owner.socket === socket && (component === undefined || entry.component === component))
      endFileEdit(key);
  }
}

/**Components of the project whose panel somebody other than this socket holds. */
function heldPanels(project, exceptSocketID) {
  return holds
    ? holds.list(project).filter(({ owner })=>{
        return owner.socket.id !== exceptSocketID;
      })
    : [];
}

/**The same, and the components whose files somebody else is editing. */
function heldComponents(project, exceptSocketID) {
  const files = [...fileEdits.values()].filter((entry)=>{
    return entry.project === project && entry.owner.socket.id !== exceptSocketID;
  }).map(({ owner, component, until })=>{
    return { owner, component, left: Math.max(0, until - performance.now()) };
  });
  return [...heldPanels(project, exceptSocketID), ...files];
}

//----- which components does an operation touch?
const below = (dir, target)=>{
  const rel = path.relative(dir, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
};
const fileEnds = (file)=>{
  return [...file.src ?? [], ...file.origin ?? []].map((e)=>{
    return e.srcNode;
  })
    .concat([...file.dst ?? [], ...file.forwardTo ?? []].map((e)=>{ return e.dstNode; }));
};

/**Held components whose settings, links or files the operations would change. */
async function touched(root, operations, held) {
  if (held.length === 0)
    return [];
  const { componentPath } = await getProjectJson(root);
  const dirOf = (id)=>{
    return path.resolve(root, componentPath[id]);
  };
  const ids = held.map(({ component })=>{
    return component;
  }).filter((id)=>{
    return componentPath[id];
  });
  const hit = new Set();
  const add = (id)=>{
    if (ids.includes(id))
      hit.add(id);
  };
  for (const op of operations) {
    [op.id, op.src, op.dst].forEach(add);
    if (!componentPath[op.id])
      continue; //made by this batch, or unknown
    if (op.op === "write_file" && typeof op.filename === "string") {
      const target = path.resolve(dirOf(op.id), op.filename);
      ids.filter((id)=>{
        return below(dirOf(id), target);
      }).forEach(add);
    }
    if (op.op === "remove_component") {
      ids.filter((id)=>{
        return below(dirOf(op.id), dirOf(id));
      }).forEach(add);
    }
    if (["remove_component", "remove_input_file", "remove_output_file"].includes(op.op)) {
      const c = await readComponentJsonByID(root, op.id);
      const files = [...c.inputFiles ?? [], ...c.outputFiles ?? []];
      const whole = op.op === "remove_component";
      files.filter((file)=>{
        return whole || file.name === op.name;
      }).flatMap(fileEnds)
        .forEach(add);
      if (whole)
        [...c.previous ?? [], ...c.next ?? [], ...c.else ?? []].forEach(add);
    }
  }
  return [...hit];
}

async function refusal(root, ids, held) {
  const rows = held.filter(({ component })=>{
    return ids.includes(component);
  });
  const editing = [];
  for (const component of new Set(rows.map((row)=>{
    return row.component;
  }))) {
    const { name } = await readComponentJsonByID(root, component).catch(()=>{
      return {};
    });
    editing.push({ component_id: component, name });
  }
  const left = Math.ceil(Math.max(...rows.map((row)=>{
    return row.left;
  })) / 1000);
  const names = editing.map(({ name })=>{
    return `'${name}'`;
  }).join(", ");
  return Object.assign(new Error(`${names} is being edited by a person on the WHEEL screen. Nothing was changed. `
    + `Try again in ${RETRY_SECONDS} seconds with the same base_revision, or set wait_for_person_s (at most ${MAX_WAIT_S}) to let this call wait. `
    + "If the person saves first, the answer is REVISION_CONFLICT: read the workflow again before editing."), {
    code: "EDIT_IN_PROGRESS",
    hold: { being_edited: editing, retry_after_s: RETRY_SECONDS, hold_ends_within_s: left }
  });
}

/**Refuse an agent's workflow edit that touches a held component. Call inside the edit queue. */
export async function assertNotHeld(root, project, operations) {
  const held = heldComponents(project);
  const ids = await touched(root, operations, held);
  if (ids.length > 0)
    throw await refusal(root, ids, held);
}

/**Same for an agent's operation on the whole project (clean, rename, delete). */
export async function assertProjectNotHeld(root) {
  const held = heldComponents(projectOf(root));
  if (held.length > 0)
    throw await refusal(root, held.map(({ component })=>{
      return component;
    }), held);
}

//----- an edit without base_revision that was refused must not overwrite what the person saved
const refused = new Map(); //editor -> project -> component -> revision at the refusal
export function rememberRefusal(actor, root, { hold }) {
  if (!refused.has(actor))
    refused.set(actor, new Map());
  const projects = refused.get(actor);
  if (!projects.has(root))
    projects.set(root, new Map());

  for (const { component_id: id } of hold.being_edited) {
    if (!projects.get(root).has(id))
      projects.get(root).set(id, getRevision(root));
  }
}

/**One conflict answer is enough: it tells the agent to read again. */
export async function assertUnchangedSinceRefusal(actor, root, operations) {
  const components = refused.get(actor)?.get(root);
  if (!components)
    return;

  for (const id of await touched(root, operations, [...components.keys()].map((component)=>{
    return { component };
  }))) {
    const revision = components.get(id);
    components.delete(id);
    const { changes, truncated } = changesSince(root, revision);
    if (truncated || changes.some((entry)=>{
      return entry.actor !== actor;
    }))
      assertRevision(root, revision);
  }
}
export function forgetRefusals(actor) {
  refused.delete(actor);
}

//----- other screens: they must not delete or replace a held component either
/**true when the edit may go on; otherwise tells the screen that asked, and answers it. */
export async function allowedFromScreen(root, socketID, operations, cb) {
  if (!socketID || (await touched(root, operations, heldComponents(projectOf(root), socketID))).length === 0)
    return true;
  getSio()?.to(socketID)
    .emit("showMessage", { message: "ほかの画面で編集中の部品に関わるため、変更しませんでした。", timeout: 6000 });
  cb?.(false);
  return false;
}
export { currentSocket };

//----- a person's save
//never taken from the panel: identity, links, files, position and state have their own events
const RESERVED = ["ID", "type", "parent", "state", "pos", "previous", "next", "else", "inputFiles", "outputFiles", "descendants"];
const same = (a, b)=>{
  return isDeepStrictEqual(a ?? null, b ?? null);
};
const isObject = (v)=>{
  return v !== null && typeof v === "object" && !Array.isArray(v);
};

async function savePersonEdit(root, holder, { id, base, values, overwrite }) {
  await assertEditable(root);
  const { componentPath } = await getProjectJson(root);
  if (!Object.hasOwn(componentPath, id))
    return { ok: false, code: "NO_SUCH_COMPONENT" };
  if (heldPanels(projectOf(root), holder.socket.id).some(({ component })=>{
    return component === id;
  })) {
    return { ok: false, code: "EDIT_IN_PROGRESS" };
  }
  const current = await readComponentJsonByID(root, id);
  const fields = Object.keys(values).filter((key)=>{
    return !same(current[key], base[key]) && !same(current[key], values[key]);
  });
  if (fields.length > 0 && overwrite !== true) {
    return { ok: false, code: "EDIT_CONFLICT", current: Object.fromEntries(fields.map((key)=>{
      return [key, current[key] ?? null];
    })) };
  }
  if (Object.keys(values).every((key)=>{
    return same(current[key], values[key]);
  }))
    return { ok: true, revision: getRevision(root) };
  const parentDir = path.dirname(await getComponentDir(root, id, true));
  if (typeof values.name === "string" && values.name !== current.name)
    await flushPendingSaves(root);
  const renamed = await updateComponent(root, id, { ...current, ...values });
  const revision = bumpRevision(root, "updateComponent", { ID: id });
  const unflagged = await clearImportNotChangedFlag(root);
  await sendWorkflow(null, root, componentPath[id] === "./" ? root : parentDir).catch(()=>{});
  if (renamed || unflagged) {
    await sendProjectJson(root).catch(()=>{});
    await sendComponentTree(root, root).catch(()=>{});
  }
  return { ok: true, revision };
}

export function registerEditHold(socket) {
  const root = socket.handshake.auth.projectRootDir;
  if (typeof root !== "string")
    return;
  const holder = new Holder(socket, root);
  const answering = (handler)=>{
    return async (request, ack)=>{
      if (typeof ack !== "function")
        return;

      try {
        ack(await handler(request));
      } catch (err) {
        ack({ ok: false, code: err.code || "SAVE_FAILED", message: err.message });
      }
    };
  };

  socket.on("savePersonEdit", answering(async (request)=>{
    if (!isObject(request) || typeof request.id !== "string" || !isObject(request.base) || !isObject(request.values)
      || Object.keys(request.values).some((key)=>{ return RESERVED.includes(key); })) {
      return { ok: false, code: "INVALID_EDIT" };
    }
    const guard = guardQueuedEdit(root);
    return enqueueProjectOperation(root, async ()=>{
      try {
        guard();
        return await savePersonEdit(root, holder, request);
      } finally {
        holder.end(request.id);
      }
    });
  }));
  //the list of components held on other screens, for a screen that has just been opened
  socket.on("getComponentHolds", answering(async ()=>{
    return { seconds, held: heldPanels(projectOf(root), socket.id).map(({ component })=>{
      return component;
    }) };
  }));
  if (!holds)
    return;
  //inside the queue: an agent's batch that is being applied ends first
  socket.on("holdComponent", answering(async (id)=>{
    if (typeof id !== "string")
      return { held: false, code: "INVALID_EDIT" };
    const guard = guardQueuedEdit(root);
    return enqueueProjectOperation(root, async ()=>{
      const project = guard();
      const { componentPath } = await assertEditable(root);
      if (!Object.hasOwn(componentPath, id))
        return { held: false, code: "NO_SUCH_COMPONENT" };
      if (!socket.connected)
        return { held: false, code: "DISCONNECTED" };
      return holder.begin(project, id) ? { held: true, seconds } : { held: false, code: "EDIT_IN_PROGRESS" };
    });
  }));
  socket.on("renewComponentHold", answering(async (id)=>{
    return { held: holder.component === id && holder.renew() };
  }));
  socket.on("releaseComponentHold", answering(async (id)=>{
    holder.end(id);
    return { held: false };
  }));
  //the text editor knows the folder of its file; the innermost component around it is held
  const componentOfFolder = (componentPath, dirname)=>{
    return Object.keys(componentPath).filter((id)=>{
      return below(path.resolve(root, componentPath[id]), path.resolve(root, dirname));
    })
      .sort((a, b)=>{
        return path.resolve(root, componentPath[b]).length - path.resolve(root, componentPath[a]).length;
      })[0];
  };
  socket.on("holdFileEdit", answering(async (dirname)=>{
    if (typeof dirname !== "string")
      return { held: false, code: "INVALID_EDIT" };
    const guard = guardQueuedEdit(root);
    return enqueueProjectOperation(root, async ()=>{
      const project = guard();
      const { componentPath } = await assertEditable(root);
      const id = componentOfFolder(componentPath, dirname);
      if (!id)
        return { held: false, code: "NO_SUCH_COMPONENT" };
      if (!socket.connected)
        return { held: false, code: "DISCONNECTED" };
      beginFileEdit(socket, project, id);
      return { held: true, seconds };
    });
  }));
  //inside the queue too, so that it cannot overtake the hold it ends
  socket.on("releaseFileEdit", answering(async (dirname)=>{
    return enqueueProjectOperation(root, async ()=>{
      const { componentPath } = await getProjectJson(root);
      const id = typeof dirname === "string" ? componentOfFolder(componentPath, dirname) : null;
      if (id)
        endFileEdits(socket, id);
      return { held: false };
    });
  }));
  socket.once("disconnect", ()=>{
    endFileEdits(socket);
    return holder.end();
  });
}
