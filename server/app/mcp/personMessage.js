/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Messages from the WHEEL screen to the connected AI agent, and its questions back.
 *
 * Browser -> server: "sendAgentMessage" {text, components: [id], relinked: [revision], files: [name]}, "answerAgentQuestion" {id, choice},
 *                    "getAgentQuestion", "getAgentTalk",
 *                    "takeAgentSuggestion" {id, choice}.
 * Server -> browsers of the project: "agentQuestion", "agentMessageGiven", "agentTalk", "agentSuggestions".
 * Attached files come through WHEEL's own upload with meta.chatFile and are stored in the project's
 * folder chat_files; "agentFileStored" {key, name} (name null: not stored) then goes to the sender.
 * The agent reads messages in the answer to its next call (tellAgent.js) or waits with person_message_wait.
 */
import path from "node:path";
import fs from "fs-extra";
import { getUnusedPath } from "../core/fileUtils.js";
import { getSio } from "../core/global.js";
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { projectList } from "../db/db.js";
import { connectionsIn } from "./linkEdits.js";
import { changesSince, onPersonEdit } from "./revision.js";
import { PersonMessages } from "./collab_core/personMessages.js";
import { assertNotReserved, fileToRead } from "./places.js";

const CHAT_FILES = "chat_files";
let enabled = false;

function show(id, event, content) {
  const root = projectList.getAll().find((e)=>{
    return e.id === id;
  })?.path;
  if (root)
    getSio()?.to(root)
      .emit(event, content);
}

export const personMessages = new PersonMessages({
  onGiven: (id, numbers)=>{ show(id, "agentMessageGiven", numbers); },
  onTalk: (id, entry)=>{
    show(id, "agentTalk", entry);
  },
  onSuggestions: (id, offer)=>{
    show(id, "agentSuggestions", offer);
  },
  onQuestion: (id, question)=>{ show(id, "agentQuestion", question); }
});

/**The screen sends IDs only; where each component is comes from the project itself. */
async function marked(root, ids) {
  const { componentPath } = await getProjectJson(root);
  return ids.map((id)=>{
    if (typeof id !== "string" || !Object.hasOwn(componentPath, id))
      throw Object.assign(new Error("a marked component is no longer in the project"), { code: "NO_SUCH_COMPONENT" });
    return { id, path: componentPath[id] };
  });
}

/**The screen sends the revisions of the person's edits; what was re-linked comes from the change log. */
export async function relinkedIn(root, revisions) {
  if (revisions.length === 0)
    return [];
  const { componentPath } = await getProjectJson(root);
  const at = (id)=>{
    return { id, path: componentPath[id] ?? null };
  };
  const entries = changesSince(root, Math.min(...revisions) - 1).changes.filter((e)=>{
    return e.actor === "gui" && revisions.includes(e.revision);
  });
  return connectionsIn(entries).map(({ change, src, dst, isElse, srcNode, srcName, dstNode, dstName })=>{
    return srcNode
      ? { change, from: at(srcNode), from_file: srcName, to: at(dstNode), to_file: dstName }
      : { change, from: at(src), to: at(dst), ...isElse && { is_else: true } };
  });
}

/**The screen sends the names it got from "agentFileStored"; the agent gets what component_read_file needs. */
async function attached(root, names) {
  if (names.length === 0)
    return [];
  const { componentPath } = await getProjectJson(root);
  const [rootID] = Object.entries(componentPath).find(([, place])=>{
    return path.normalize(place) === "./" || path.normalize(place) === ".";
  });
  return Promise.all(names.map(async (name)=>{
    if (typeof name !== "string" || name !== path.basename(name))
      throw Object.assign(new Error("not the name of an attached file"), { code: "NO_SUCH_FILE" });
    const filename = `${CHAT_FILES}/${name}`;
    try {
      const { read } = await fileToRead(root, root, filename);
      return { component_id: rootID, filename, bytes: (await read(0)).size };
    } catch {
      throw Object.assign(new Error("an attached file is no longer in the project"), { code: "NO_SUCH_FILE" });
    }
  }));
}

/**
 * An uploaded file from the chat window.
 * @param {object} event - "saved" of the uploader
 * @param {object} socket - of the sender
 * @param {Function} store - onUploadFileSaved, WHEEL's own way to put an upload into a project
 */
export async function receiveChatFile(event, socket, store) {
  const { meta } = event.file;
  const root = socket.handshake.auth.projectRootDir;
  let name = null;
  try {
    const wanted = path.basename(String(meta.orgName).replaceAll("\\", "/"));
    if (!enabled || !event.file.success || [".", "..", ""].includes(wanted))
      throw new Error("not stored");
    assertNotReserved(path.join(CHAT_FILES, wanted));
    const dir = path.join(root, CHAT_FILES);
    const target = await getUnusedPath(dir, wanted);
    //Only these: what else the browser sent must not decide where the file goes.
    event.file.meta = { projectRootDir: root, currentDir: dir, componentDir: root, orgName: path.basename(target), clientID: socket.id, skipGit: false, overwrite: false };
    await store(event, socket);
    if (await fs.pathExists(target))
      name = path.basename(target);
  } catch {
    if (event.file.pathName)
      await fs.remove(event.file.pathName);
  }
  socket.emit("agentFileStored", { key: meta.chatFile, name });
}

onPersonEdit((id, revision)=>{
  personMessages.edited(id, revision);
});

/**Called when the MCP endpoint is on. Without it no agent can read a message, and the screen shows no button. */
export function enablePersonMessages() {
  enabled = true;
}

export function registerPersonMessage(socket) {
  if (!enabled)
    return;
  const root = socket.handshake.auth.projectRootDir;
  const project = ()=>{
    return projectList.getAll().find((e)=>{
      return e.path === root;
    })?.id;
  };
  if (typeof root !== "string")
    return;
  const answering = (handler)=>{
    return async (request, ack)=>{
      if (typeof ack !== "function")
        return;

      try {
        const id = project();
        if (!id)
          throw Object.assign(new Error("the project was closed or renamed"), { code: "NOT_FOUND" });
        ack({ ok: true, ...await handler(id, request ?? {}) });
      } catch (err) {
        ack({ ok: false, code: err.code || "FAILED" });
      }
    };
  };
  socket.on("sendAgentMessage", answering(async (id, { text, components = [], relinked = [], files = [] })=>{
    if (!Array.isArray(components) || components.length > 100)
      throw Object.assign(new Error("too many components"), { code: "TOO_MANY_COMPONENTS" });
    if (!Array.isArray(relinked) || relinked.length > 100 || !relinked.every(Number.isInteger))
      throw Object.assign(new Error("relinked is a list of revisions"), { code: "BAD_REVISIONS" });
    if (!Array.isArray(files) || files.length > 10)
      throw Object.assign(new Error("too many files"), { code: "TOO_MANY_FILES" });
    const connections = await relinkedIn(root, relinked);
    return { number: personMessages.add(id, { text, components: await marked(root, components), connections, files: await attached(root, files) }) };
  }));
  socket.on("answerAgentQuestion", answering((id, { id: question, choice })=>{
    return { accepted: personMessages.answer(id, question, choice) };
  }));
  socket.on("takeAgentSuggestion", answering((id, { id: offer, choice })=>{
    return { number: personMessages.take(id, offer, choice) };
  }));
  socket.on("getAgentTalk", answering((id)=>{
    return { ...personMessages.talk(id), suggestions: personMessages.suggested(id) };
  }));
  socket.on("getAgentQuestion", answering((id)=>{
    return { question: personMessages.open(id) };
  }));
}
