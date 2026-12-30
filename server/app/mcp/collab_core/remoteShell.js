/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Text for command lines that a shell on a remote host reads. No WHEEL imports.
 *
 * WHEEL writes command lines such as "cd <folder> && qsub -q <queue> <options> ./<script>". Every
 * part must stay what it is, whatever characters it has:
 *
 *   word         any text as one word: names of files, queues and jobs
 *   inQuotes     the same, always in double quotes
 *   place        a path as one word; ~ at the beginning and $NAME are still expanded
 *   pattern      like place, and wildcards (* ? [ ] { , }) still select files
 *   environment  NAME=value for env; $NAME in a value is still expanded
 *   options      a list of options as a person writes it at a prompt. It cannot be quoted as a whole,
 *                because the shell has to split it. Quotes and $NAME work; what would start or feed
 *                another command is refused
 *   plainPlace   a path for programs that quote it themselves, or not at all, depending on their
 *                version (rsync): checked instead of quoted
 *
 * Text without special characters stays as it is.
 */
const PLAIN = /^[\w@%+=:,./-]+$/;
const VARIABLE = /\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})/;
const HOME = /^~[\w.-]*(?:\/|$)/;
//eslint-disable-next-line no-control-regex -- control characters are what it looks for
const CONTROL = /[\x00-\x1f\x7f]/;

function refuse(what, text, why) {
  throw Object.assign(new Error(`${what} ${JSON.stringify(text)} cannot be used on a remote host: ${why}`), { code: "REMOTE_TEXT_REFUSED" });
}

function visible(what, text) {
  const value = String(text);
  if (CONTROL.test(value))
    refuse(what, value, "it has a line break or another control character.");
  return value;
}

export function word(text, what = "The name") {
  const value = visible(what, text);
  return PLAIN.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

export function inQuotes(text, what = "The text") {
  return `"${visible(what, text).replace(/["$`\\]/g, "\\$&")}"`;
}

function quoteExcept(value, kept) {
  const home = HOME.exec(value)?.[0] ?? "";
  const parts = value.slice(home.length).split(new RegExp(`(${kept.source})`));
  //split with a group: the parts at odd places are what is kept
  return home + parts.map((part, i)=>{
    if (part === "")
      return "";
    if (i % 2 === 0)
      return word(part);
    return part.startsWith("$") ? `"${part}"` : part;
  }).join("");
}

export function place(text, what = "The path") {
  return quoteExcept(visible(what, text), VARIABLE);
}

/**A file that somebody chose from a list: the folder is a place, its own name is only a name. */
export function fileIn(text, what = "The file name") {
  const [, folder, name] = /^(.*\/)?([^/]*\/*)$/s.exec(visible(what, text));
  return (folder ? place(folder, what) : "") + (name === "" ? "" : word(name, what));
}

export function pattern(text, what = "The file name") {
  return quoteExcept(visible(what, text), new RegExp(`${VARIABLE.source}|[*?[\\]{},]`));
}

export function plainPlace(text, what = "The path", { wildcards = false } = {}) {
  const value = visible(what, text);
  const rest = value.replace(HOME, "").replace(new RegExp(VARIABLE.source, "g"), "");
  const special = (wildcards ? /[\s"'`$&;|<>()\\#!~]/ : /[\s"'`$&;|<>()\\#!~*?[\]{}]/).exec(rest)?.[0];
  if (special)
    refuse(what, value, `it has the character ${JSON.stringify(special)}. Use letters, digits and _ - . / @ % + = : , only; ~ at the beginning and $NAME are possible.`);
  return value;
}

/**Read text as a shell does. Returns why it is refused, and whether it is more than one word. */
function read(value) {
  let quote = null;
  let split = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quote === "'") {
      if (c === "'")
        quote = null;
    } else if (c === "\\") {
      if (++i === value.length)
        return { why: "it ends with \\." };
    } else if (c === "`" || (c === "$" && value[i + 1] === "(")) {
      return { why: "it would run a command (` or $( )." };
    } else if (quote === "\"") {
      if (c === "\"")
        quote = null;
    } else if (c === "'" || c === "\"") {
      quote = c;
    } else if (/[;&|<>()]/.test(c)) {
      return { why: `it has the character ${c} outside of quotes, which would start or feed another command. Put the value in quotes if it belongs there.` };
    } else if (/\s/.test(c)) {
      split = true;
    } else if (c === "#" && (i === 0 || /\s/.test(value[i - 1]))) {
      return { why: "a word begins with #, and the shell would ignore the rest." };
    }
  }
  return quote ? { why: `the quote ${quote} is not closed.` } : { split };
}

export function options(text, what = "The options") {
  const value = visible(what, String(text ?? "").trim());
  const { why } = read(value);
  if (why)
    refuse(what, value, why);
  return value;
}

export function environment(env) {
  const entries = Object.entries(env ?? {});
  if (entries.length === 0)
    return "";
  return entries.reduce((line, [name, value])=>{
    if (!/^[^=\-\s][^=]*$/.test(name))
      refuse("The name of the environment variable", name, "it is empty, or has = or begins with - or a space.");
    const what = `The value of the environment variable ${name}`;
    const text = visible(what, value);
    //one word already, possibly with quotes that somebody put there for the shell: as it is
    const { why, split } = read(text);
    return `${line} ${word(name)}=${why || split ? place(text, what) : text}`;
  }, "env");
}
