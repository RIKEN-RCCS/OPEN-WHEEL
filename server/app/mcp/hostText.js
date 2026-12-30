/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Which characters the settings of a remote host may contain.
 *
 * WHEEL logs in through a shell on its own computer: ssh-client-wrapper types "ssh <address> -l
 * <user> -p <port> -i <key file>" into it. Folders and the start-up file go to a shell on the remote
 * host. None of these can be quoted there without a change of that package, so each field may only
 * have the characters it needs. Checked when a host is saved or proposed, and again before a
 * connection, because the settings file can also be changed by hand.
 */
import { plainPlace } from "./collab_core/remoteShell.js";
import { safeHostText } from "./publicHost.js";

//Names, IPv4 and aliases of ~/.ssh/config; IPv6 with or without [ ], and %eth0 for a local link.
const ADDRESS = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]*|\[[0-9A-Fa-f:.]+(?:%[A-Za-z0-9._-]+)?\]|(?=[^%]*:)[0-9A-Fa-f:.]+(?:%[A-Za-z0-9._-]+)?)$/;
//@ and + occur in the names of central logins (taro@example.jp)
const USER = /^[A-Za-z0-9_][A-Za-z0-9._@+-]*$/;
const URL_TEXT = /^https?:\/\/[A-Za-z0-9.:/_%~+-]+$/;

const given = (value)=>{
  return value !== undefined && value !== null && value !== "";
};
const matches = (pattern, rule)=>{
  return (value)=>{
    if (typeof value !== "string" || !pattern.test(value))
      throw new Error(rule);
  };
};
const isPlace = (value)=>{
  try {
    plainPlace(value);
  } catch {
    throw new Error("letters, digits and _ - . / @ % + = : , only; ~ at the beginning and $NAME are possible");
  }
};
const userRule = matches(USER, "letters, digits and . _ - @ + only, and not - at the beginning");
const optionRule = matches(/^[A-Za-z0-9_./=:,@%+~-]+$/, "letters, digits and _ . / = : , @ % + ~ - only");
const RULES = {
  host: ["address", matches(ADDRESS, "a host name, an alias of the SSH settings or an IP address: letters, digits and . _ - only, or an IPv6 address")],
  user: ["user name", userRule],
  username: ["user name", userRule],
  loginname: ["user name", userRule],
  port: ["port", (value)=>{
    if (!/^\d+$/.test(String(value)) || Number(value) > 65535)
      throw new Error("a number up to 65535");
  }],
  keyFile: ["key file", isPlace],
  path: ["work directory", isPlace],
  sharedPath: ["shared directory", isPlace],
  rcfile: ["start-up file", isPlace],
  JWTServerUser: ["user name of the JWT server", userRule],
  JWTServerURL: ["address of the JWT server", matches(URL_TEXT, "an address that begins with http:// or https://, without spaces and special characters")],
  //not in WHEEL's settings page, but read from a settings file that has them
  ControlPersistDir: ["directory for connections", isPlace],
  identityAgent: ["agent socket", isPlace],
  managedAgentSock: ["agent socket", isPlace],
  sshopt: ["ssh option", optionRule]
};

/**
 * @param {object} host - remote host settings
 * @returns {string|null} - what to correct. The value is left out: it can be anything
 */
export function hostProblem(host) {
  for (const [key, [label, check]] of Object.entries(RULES)) {
    try {
      if (given(host[key]))
        check(host[key]);
    } catch (err) {
      return `The ${label} of the host cannot be used. Allowed: ${err.message}.`;
    }
  }
  try {
    for (const option of host.sshOpt ?? [])
      optionRule(option);
  } catch (err) {
    return `An ssh option of the host cannot be used. Allowed: ${err.message}.`;
  }
  return null;
}

/**true when a setting has characters that a person cannot see, or the text of a key */
export function hasHiddenText(host) {
  return Object.values(host).flat()
    .some((value)=>{
      return typeof value === "string" && !safeHostText(value);
    });
}

export const HOST_TEXT_REFUSED = "HOST_TEXT_REFUSED";
export function assertHostText(host) {
  const problem = hostProblem(host);
  if (problem)
    throw Object.assign(new Error(`${problem} Correct it on WHEEL's remote host page.`), { code: HOST_TEXT_REFUSED });
}
