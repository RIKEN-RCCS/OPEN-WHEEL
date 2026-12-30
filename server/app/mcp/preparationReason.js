/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Why the preparation of a run failed, as an AI agent may read it (project_wait, project_status).
 *
 * Only texts written by WHEEL itself pass, whose variable parts are names the agent can list anyway
 * (hosts, users, components, storage paths) and the state of the signer page. Any other error can
 * hold output of ssh or a Gfarm command, a file path or something a person typed: the agent is told
 * where the person can read it.
 */
import { safeHostText } from "./publicHost.js";

/**errors whose whole message is made in keyLogin.js, hostText.js, agent_relay/mount.js and connectionAccess.js */
const OWN_CODES = ["SSH_KEY_LOGIN_REQUIRED", "AGENT_RELAY_NO_SIGNER", "SSH_DISCONNECT_FAILED", "SSH_LOGIN_FAILED", "HOST_TEXT_REFUSED"];

/**agentRelayHint() */
const HINT = "(?: \\((?:WHEEL's |the )?browser ssh signer[^()]*\\))?";
const OWN_TEXTS = [
  "SSH connection not allowed\\. Review the registered host in WHEEL\\.",
  "SSH authentication failed",
  `ssh connection failed due to unknown reason${HINT}`,
  "Control socket creation failedyou can avoid this error by using SSH_CONTROL_PERSIST_DIR environment variable please refer to https://riken-rccs\\.github\\.io/OPEN-WHEEL/attention",
  "source file (?:selection|upload) for .{1,200} canceled"
].map((text)=>{ return new RegExp(`^${text}$`); });

export const ONLY_ON_SCREEN = "The reason can contain file paths or program output, so it is not passed to an AI agent. "
  + "It is shown at the bottom of the WHEEL workflow screen and in the project's wheel.log. Ask the user to read it there.";

/**
 * @param {Error} err - what stopped the preparation
 * @returns {string} - the reason the person sees on the screen, or where to find it
 */
export function preparationReason(err) {
  let text = String(err?.message ?? "").trim()
    .replace(/\n/g, " ");
  let own = OWN_CODES.includes(err?.code) || OWN_TEXTS.some((pattern)=>{
    return pattern.test(text);
  });
  if (err?.reason === "invalidRemoteStorage") {
    text = `you do not have write permission to ${err.storagePath} on ${err.host}`;
    own = true;
  }
  return own && text.length <= 1000 && safeHostText(text) ? text : ONLY_ON_SCREEN;
}
