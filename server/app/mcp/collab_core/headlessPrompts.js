/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Interactive requests addressed to a client that cannot answer them (an MCP session has no
 * browser) would otherwise wait forever. Decline them at once with the value the requester
 * already treats as "the user cancelled", so nothing is discarded, guessed or forwarded,
 * and keep a short, secret-free record the agent can read back.
 * WHEEL-independent: the caller decides which rooms are headless.
 */

//Answer per event: what the requester's own code handles as a cancellation.
const CANCEL_ANSWER = {
  askPassword: [null],
  askHostMap: [null],
  askSourceFilename: [null],
  askUploadSourceFile: [null],
  unsavedFiles: [["cancel"]]
};

const HINT = {
  askPassword: "load the key into ssh-agent for the WHEEL server user; passwords and passphrases are not accepted over MCP",
  askHostMap: "map the imported project's hosts in the browser",
  askSourceFilename: "choose the source file in the browser or leave exactly one candidate file",
  askUploadSourceFile: "upload the source file in the browser",
  unsavedFiles: "files were edited since the last save. To run again with your edits, call project_clean with keep_edits: true. To discard them, ask the user to press the cleanup button in the browser",
  requestOIDCAuth: "authenticate to the host in the browser"
};

//Only names and modes are kept; prompt payloads (file lists, URLs, callbacks) are dropped.
function describe(event, args) {
  const record = { event, at: new Date().toISOString() };
  if (HINT[event])
    record.hint = HINT[event];
  if (event === "askPassword") {
    if (typeof args[0] === "string")
      record.host = args[0];
    if (typeof args[1] === "string")
      record.mode = args[1].trim();
    //WHEEL passes the JWT server URL in slot 3 for Gfarm. Never record it.
    if (record.mode === "passphrase" && typeof args[2] === "string" && args[2].trim()) {
      record.hint = "Gfarm requires JWT authentication. Check that jwt-agent is running on the configured host. Do not send a passphrase over MCP.";
    }
  }
  return record;
}

export function createPromptDecliner({ isHeadless, limit = 20 }) {
  const declined = new Map();

  function decline(room, event, args) {
    const ack = args[args.length - 1];
    if (typeof ack !== "function" || !isHeadless(room)) {
      return false;
    }
    const list = declined.get(room) || [];
    list.push(describe(event, args));
    declined.set(room, list.slice(-limit));
    const answer = CANCEL_ANSWER[event] || [null];
    setImmediate(()=>{
      ack(...answer);
    });
    return true;
  }

  function take(room) {
    const list = declined.get(room) || [];
    declined.delete(room);
    return list;
  }

  return { decline, take };
}
