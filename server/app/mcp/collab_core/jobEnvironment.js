/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//Build a fresh environment. Never copy ambient credentials or server paths.
//This controls process inheritance only. It cannot restrict filesystem access.
const reservedNames = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "BASH_ENV",
  "ENV",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "SSH_ASKPASS",
  "WHEEL_TEMPD",
  "WHEEL_URL",
  "__PROTO__"
]);
const reservedPrefixes = [
  "WHEEL_MCP_",
  "WHEEL_JOB_IMAGE",
  "WHEEL_REVIEW_",
  "WHEEL_CONFIG_",
  "WHEEL_SESSION_",
  "WHEEL_USER_DB_",
  "GIT_CONFIG_"
];

export function jobEnvironment(cwd, variables = {}) {
  const env = Object.assign(Object.create(null), {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: cwd,
    SHELL: "/bin/sh",
    LANG: "C.UTF-8"
  });
  for (const [key, value] of Object.entries(variables ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
      continue;
    const name = key.toUpperCase();
    if (reservedNames.has(name) || reservedPrefixes.some((prefix)=>{
      return name.startsWith(prefix);
    }))
      continue;
    //null becomes the text "null", as WHEEL documents by test for WHEEL_PREV_INDEX in the first pass of a loop
    if (value === null || ["string", "number", "boolean"].includes(typeof value))
      env[key] = String(value);
  }
  return env;
}
