/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * collab_core - what the answer of ssh or of a job submit command means. No WHEEL imports.
 *
 * The answers are text from another computer: they are only compared with known patterns here.
 * Everything returned for an AI agent is a fixed text, plus an exit code and a job number.
 */

/**kind of a failed ssh login -> the fixed text for it */
export const SSH_FAILURES = {
  changed: "the host key of the host has changed. Someone may be intercepting the connection, or the host was reinstalled. Ask its administrator before you replace the old key in known_hosts.",
  unknown_key: "the host key of the host is not registered. Log in once with ssh in a terminal, compare the fingerprint with the one published for the host, and answer yes.",
  name: "the name of the host was not found. Check the address in the host settings.",
  refused: "the host refused the connection. Check the address and the port, and that its SSH server is running.",
  unreachable: "there is no network route to the host. Check the network and whether a VPN is needed.",
  closed: "the host closed the connection before the login. Try again later, and ask its administrator if it continues.",
  timeout: "the login did not finish in time. The host did not answer, or the key was not confirmed in time."
};

const SSH_PATTERNS = [
  ["changed", /REMOTE HOST IDENTIFICATION HAS CHANGED/],
  ["unknown_key", /Host key verification failed|No \S+ host key is known for/],
  ["name", /Could not resolve hostname/],
  ["refused", /Connection refused/],
  ["unreachable", /No route to host|Network is unreachable/],
  ["timeout", /(?:Connection|Operation) timed out|^can not connect within \d+ sec/m],
  ["closed", /kex_exchange_identification|Connection (?:closed|reset) by .*port \d+/]
];

/**
 * @param {...string} texts - error message and output of ssh, before any login
 * @returns {string|undefined} - a key of SSH_FAILURES
 */
export function sshFailureKind(...texts) {
  const text = texts.filter((x)=>{
    return typeof x === "string";
  }).join("\n");
  return SSH_PATTERNS.find(([, pattern])=>{
    return pattern.test(text);
  })?.[0];
}

export const sshFailureText = (kind)=>{
  return SSH_FAILURES[kind] && `ssh connection failed: ${SSH_FAILURES[kind]}`;
};

const LOGIN_FAILED = "the login to the host failed";

/**
 * Why the command never ran: ssh failed before or during the login. undefined when it may have run.
 * @param {string} output - of the ssh command that failed with ssh's own exit code 255
 * @param {Error} [err] - thrown by ssh-client-wrapper, which logs in first and then runs the command
 */
export function notSentReason(output, err) {
  if (err) {
    if (err.code === "TIMEEXPIRE" || err.message === "signal caught")
      return undefined;
    const kind = sshFailureKind(err.message);
    if (kind)
      return SSH_FAILURES[kind];
    return /^(?:Permission denied|Bad port|Control socket creation failed)/.test(err.message) ? LOGIN_FAILED : undefined;
  }
  //these texts come before the login only; "timed out" and "closed" can also end a session
  const kind = sshFailureKind(output);
  if (["changed", "unknown_key", "name", "refused", "unreachable"].includes(kind) || /kex_exchange_identification/.test(output))
    return SSH_FAILURES[kind];
  return /Permission denied \((?:publickey|password|keyboard-interactive|gssapi)/.test(output) ? LOGIN_FAILED : undefined;
}

//Slurm's client gives up while its controller may still take the job.
const CONTROLLER_SILENT = /timed? ?out|Zero Bytes were transmitted|Unexpected message received|Communication connection failure|Unable to contact slurm controller|Connection reset|Broken pipe|Transport endpoint/i;
const CHECK = "The job may have been accepted. Before running again, check on the host whether it is in the queue or has already run (Slurm: squeue and sacct; Fugaku: pjstat).";

/**
 * What a submission that gave no usable job number means.
 * @param {object} answer
 * @param {number} [answer.rt] - exit code of the submit command; absent when ssh.exec threw
 * @param {Error} [answer.err] - what ssh.exec threw
 * @param {string} answer.output - stdout and stderr of the submit command
 * @param {string} answer.reJobID - the scheduler's pattern for the job number
 * @returns {{code: "refused"|"unclear"|"not_sent", exit_code?: number, reason: string, job_number?: string}}
 *   refused: the command said no. unclear: the job may exist. not_sent: ssh failed before the command ran
 */
export function readSubmitAnswer({ rt, err, output = "", reJobID }) {
  const result = Number.isInteger(rt) ? { exit_code: rt } : {};
  const number = reJobID && new RegExp(reJobID, "m").exec(output)?.[1];
  if (number && /^[\d_[\]]{1,30}$/.test(number)) {
    return { code: "unclear", ...result, job_number: number, reason: "the submit command reported an error and a job number" };
  }
  if (err || rt === 255) {
    const reason = notSentReason(output, err);
    if (reason)
      return { code: "not_sent", ...result, reason };
    return { code: "unclear", ...result, reason: err?.code === "TIMEEXPIRE" ? "the submit command did not answer in time" : "the connection was lost while the job was being submitted" };
  }
  if (rt === 0)
    return { code: "unclear", ...result, reason: "the submit command reported success, but no job number" };
  if (rt > 128)
    return { code: "unclear", ...result, reason: "the submit command was interrupted" };
  if (CONTROLLER_SILENT.test(output))
    return { code: "unclear", ...result, reason: "the scheduler did not answer the submit command in time" };
  return { code: "refused", ...result, reason: "the submit command refused the job" };
}

/**for an AI agent: fixed text only */
export function submitDetail({ code, reason, exit_code: exitCode, job_number: number }) {
  const exit = exitCode === undefined ? "" : ` (exit code ${exitCode})`;
  const screen = " What the command printed is not passed to an AI agent; it is shown in the component's panel on the WHEEL screen and in wheel.log.";
  if (code === "not_sent")
    return `The job was not submitted: ${reason}`;
  if (code === "refused")
    return `The job was not submitted: ${reason}${exit}.${screen} Ask the user to read it there before you change the submit options.`;
  return `It is not known whether the job was submitted: ${reason}${exit}.${number ? ` The answer names job ${number}.` : ""} ${CHECK} Do not run the project again until the user has checked.${screen}`;
}

const REASON_JA = {
  "the submit command reported an error and a job number": "投入コマンドが、エラーとジョブ番号の両方を返しました",
  "the submit command did not answer in time": "投入コマンドの答えが、時間内に届きませんでした",
  "the connection was lost while the job was being submitted": "ジョブを投入している間に、接続が切れました",
  "the submit command reported success, but no job number": "投入コマンドは成功しましたが、ジョブ番号が返りませんでした",
  "the submit command was interrupted": "投入コマンドが、途中で止まりました",
  "the scheduler did not answer the submit command in time": "ジョブスケジューラが、時間内に答えませんでした",
  "the submit command refused the job": "投入コマンドが、ジョブを受け付けませんでした",
  [LOGIN_FAILED]: "接続先にログインできませんでした",
  [SSH_FAILURES.changed]: "接続先のホスト鍵が、登録されているものと違います。接続先の管理者に確かめてください",
  [SSH_FAILURES.unknown_key]: "接続先のホスト鍵が、登録されていません",
  [SSH_FAILURES.name]: "接続先の名前が見つかりません",
  [SSH_FAILURES.refused]: "接続先が、接続を断りました",
  [SSH_FAILURES.unreachable]: "接続先までの通信経路がありません",
  [SSH_FAILURES.closed]: "接続先が、ログインの前に接続を切りました",
  [SSH_FAILURES.timeout]: "ログインが、時間内に終わりませんでした"
};

/**for the person */
export function submitMessage({ code, reason, exit_code: exitCode, job_number: number }) {
  const exit = exitCode === undefined ? "" : `（終了コード ${exitCode}）`;
  if (code !== "unclear")
    return `ジョブは投入されていません。${REASON_JA[reason]}${exit}。`;
  return `ジョブが投入されたか分かりません。${REASON_JA[reason]}${exit}。${number ? `答えにあるジョブ番号は ${number} です。` : ""}`
    + "受け付けられている場合があります。もう一度実行する前に、接続先でジョブがあるか確かめてください（Slurm では squeue と sacct、「富岳」では pjstat）。";
}

/**the answer itself, for the person: one line, bounded, without control or direction characters */
export function oneLine(text, limit = 500) {
  const line = String(text)
    //eslint-disable-next-line no-control-regex -- control characters are what it looks for
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\s*[\r\n]+\s*/g, " / ")
    //eslint-disable-next-line no-control-regex -- control characters are what it looks for
    .replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/^[ /]+|[ /]+$/g, "");
  return line.length > limit ? `${line.slice(0, limit)}…` : line;
}
