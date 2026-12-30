/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { isDeepStrictEqual } from "node:util";

//Keep the same text policy for MCP input, legacy settings and review screens.
export function safeHostText(value) {
  //eslint-disable-next-line no-control-regex -- control characters are what it looks for
  return typeof value === "string" && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|-----BEGIN/i.test(value);
}

//New schema fields require explicit review before being shown to clients.
export function visibleHost(record) {
  if (!record)
    return record;
  const out = {};
  for (const key of ["id", "user", "name", "host", "port", "username", "keyFile", "jobScheduler", "path", "numJob"]) {
    const value = record[key];
    if (typeof value === "number" || safeHostText(value))
      out[key] = value;
  }
  if (Array.isArray(record.queue))
    out.queue = record.queue.filter(safeHostText);
  return out;
}

//The GUI needs scheduler, shared storage and connection settings omitted from MCP.
//Work on a copy. getAll() returns the live database array.
export function guiHost(record) {
  const view = visibleHost(record);
  if (!view)
    return view;
  normalizeUser(view);

  for (const key of [
    "useBulkjob",
    "useStepjob",
    "sharedHost",
    "sharedPath",
    "sharedWithLocalhost",
    "localSharedPath",
    "renewInterval",
    "statusCheckInterval",
    "maxStatusCheckError",
    "execInterval",
    "readyTimeout",
    "rcfile",
    "prependCmd",
    "useGfarm",
    "JWTServerUser",
    "JWTServerURL"
  ]) {
    const value = record[key];
    if (typeof value === "number" || typeof value === "boolean" || safeHostText(value))
      view[key] = value;
  }
  return view;
}

function normalizeUser(view) {
  if (view.username) {
    if (!view.user)
      view.user = view.username;
    delete view.username;
  }
}

//A copy duplicates hidden fields and a replacement drops them. Both operations
//require the source to be fully represented by the GUI settings.
export function canCopyHost(row) {
  if (!row || (row.user && row.username && row.user !== row.username))
    return false;
  const source = { ...row };
  normalizeUser(source);
  return isDeepStrictEqual(source, guiHost(row));
}
