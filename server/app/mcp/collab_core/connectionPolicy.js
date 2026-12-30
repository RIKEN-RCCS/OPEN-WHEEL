/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//Connection grants are in memory. Each grant binds one exact saved host
//configuration to one generation of pooled SSH clients.
import { createHash, randomUUID } from "node:crypto";

function fingerprint(host) {
  //GUI projection can reorder host fields. Only sort top-level object keys,
  //leaving the values (including ordered queues) intact.
  const ordered = Object.fromEntries(Object.keys(host).sort()
    .map((key)=>{ return [key, host[key]]; }));
  return createHash("sha256").update(JSON.stringify(ordered))
    .digest("hex");
}

export function connectionPolicy(lookup, audit) {
  const grants = new Map();
  const pool = new WeakMap();

  function record(id, event) {
    //No user-controlled text, credentials, paths, server output or session IDs.
    audit({ host: createHash("sha256").update(String(id))
      .digest("hex")
      .slice(0, 16), event });
  }

  function grantFor(host) {
    if (!host)
      return;
    const grant = grants.get(host.id);
    if (grant && grant.version !== fingerprint(host)) {
      revoke(host.id);
      return;
    }
    return grant;
  }

  function revoke(id) {
    if (grants.delete(id))
      record(id, "revoked");
  }

  function view(host) {
    const grant = grantFor(host);
    return { id: host.id, version: fingerprint(host), generation: grant?.generation ?? null };
  }

  function decide(snapshot, allow) {
    const current = lookup(snapshot?.id);
    if (!current)
      return false;
    const latest = view(current);
    if (latest.version !== snapshot.version || latest.generation !== snapshot.generation)
      return false;
    if (!allow)
      revoke(current.id);
    else if (!latest.generation) {
      grants.set(current.id, { version: latest.version, generation: randomUUID() });
      record(current.id, "allowed");
    }
    return true;
  }

  function deny(id) {
    record(id, "denied");
    throw new Error("SSH connection not allowed. Review the registered host in WHEEL.");
  }

  function requireGrant(host) {
    const grant = grantFor(lookup(host.id));
    if (!grant || fingerprint(host) !== grant.version)
      deny(host.id);
    return grant;
  }

  function requireCurrent(id, grant) {
    if (!grant || grantFor(lookup(id)) !== grant)
      deny(id);
  }

  function reuse(id, ssh) {
    const grant = grantFor(lookup(id));
    if (!grant || pool.get(ssh) !== grant)
      deny(id);
    record(id, "reused");
    return ssh;
  }

  //Transport errors can include the command, host details and stderr. Only
  //expose the outcome to callers that log or serialize job preparation errors.
  async function disconnect(id, ssh) {
    try {
      await ssh.disconnect();
      return true;
    } catch {
      record(id, "disconnect-failed");
      return false;
    }
  }

  async function connect(host, open) {
    const grant = requireGrant(host);
    record(host.id, "authentication-started");
    let ssh;
    try {
      //WHEEL adds prompt callbacks and transport defaults to this object.
      ssh = await open(structuredClone(host));
      if (!ssh)
        throw new Error("SSH authentication failed");
    } catch (err) {
      //A late error belongs to the withdrawn grant. Keep its transport
      //details out of the reply and the new grant's authentication history.
      requireCurrent(host.id, grant);
      grant.result = err?.reason === "CANCELED" ? "cancelled" : "failed";
      record(host.id, err?.reason === "CANCELED" ? "authentication-cancelled" : "authentication-failed");
      throw err;
    }
    if (grantFor(lookup(host.id)) !== grant) {
      await disconnect(host.id, ssh);
      deny(host.id);
    }
    grant.result = "connected";
    pool.set(ssh, grant);
    record(host.id, "authenticated");
    return ssh;
  }

  //Only the latest completed authentication in this grant, never error text.
  const lastResult = (host)=>{
    return grantFor(host)?.result ?? null;
  };
  return { view, decide, revoke, requireGrant, requireCurrent, connect, disconnect, reuse, lastResult };
}
