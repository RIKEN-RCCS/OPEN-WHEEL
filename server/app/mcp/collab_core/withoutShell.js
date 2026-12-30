/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Start programs with their arguments as a list instead of one command line, so that every file name
 * stays a name, whatever characters it has. No WHEEL imports.
 */
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

//subcommands whose arguments after "--" are paths. ":(top)x" or "*.txt" is a file name there, too
const PATHS = ["add", "checkout", "clean", "commit", "diff", "reset", "rm"];

/**
 * What a shell made of the arguments that WHEEL gives, for names without special characters:
 * quotes around a commit message go away, "-e wheel.log" is two arguments, an empty one is none.
 */
export function gitArguments(args) {
  const list = args.flatMap((arg, i)=>{
    if (args[0] === "commit" && args[i - 1] === "-m")
      return [arg.replace(/^"([\s\S]*)"$/, "$1")];
    if (args[0] === "clean" && arg === "-e wheel.log")
      return ["-e", "wheel.log"];
    return arg === "" ? [] : [arg];
  });
  const literal = args[0] === "status" || (PATHS.includes(args[0]) && args.includes("--"));
  return literal ? ["--literal-pathspecs", ...list] : list;
}

/**In place of child_process.spawn in core/gitOperator2.js, which passes shell: true. */
export function spawnGit(command, args, options) {
  return spawn(command, gitArguments(args), { ...options, shell: false });
}

/**In place of the command line in core/rsync.js. */
export function rsync(excluded, src, dst) {
  return promisify(execFile)("rsync", ["-av", ...excluded.filter((name)=>{
    return typeof name === "string";
  }).map((name)=>{ return `--exclude=${name}`; }), "--", src, dst]);
}

/**A script's path for a shell that starts it. Names without special characters stay as they are. */
export function shellPath(file) {
  if (process.platform === "win32" || /^[\w./+@%:,=-]+$/.test(file))
    return file;
  return `'${file.replaceAll("'", "'\\''")}'`;
}
