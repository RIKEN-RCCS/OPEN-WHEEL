/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Text that WHEEL evaluates: conditions (as JavaScript) and templates (nunjucks). No WHEEL imports.
 *
 *   isSimpleExpression    what an AI agent may give as a condition besides a script file
 *   declarations          the variables of a condition, with their values as plain strings
 *   closeTemplates        templates get the values given to them and nothing else of the server
 */
const TOKEN = /\s+|(?<number>(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)|(?<text>"(?:[^"\\\p{Cc}\u2028\u2029]|\\["'\\nt])*"|'(?:[^'\\\p{Cc}\u2028\u2029]|\\["'\\nt])*')|(?<name>[A-Za-z_]\w*)|(?<refused>\+\+|--)|(?<sign>===|!==|==|!=|<=|>=|&&|\|\||[<>+\-*/%!()])/uy;
//words with a meaning of their own in JavaScript; true, false, null and undefined are values
const WORDS = new Set(("arguments await break case catch class const continue debugger default delete do else enum eval export extends finally for function "
  + "if import in instanceof let new return super switch this throw try typeof var void while with yield").split(" "));
const MAX_LENGTH = 1000;

/**
 * Numbers, strings, names of variables, comparisons, arithmetic, && || ! and brackets: no calls, no
 * properties, no assignments.
 * @param {string} text - the condition
 * @returns {boolean} true when it is only that, and complete
 */
export function isSimpleExpression(text) {
  if (text.length > MAX_LENGTH)
    return false;
  let open = 0;
  let wantsValue = true;
  TOKEN.lastIndex = 0;

  while (TOKEN.lastIndex < text.length) {
    const { groups } = TOKEN.exec(text) ?? {};
    if (!groups || groups.refused)
      return false;
    const { sign, name } = groups;
    if (name && WORDS.has(name))
      return false;
    const value = groups.number ?? groups.text ?? name;
    if (value !== undefined) {
      //two values side by side, for example 1abc
      if (!wantsValue)
        return false;
      wantsValue = false;
    } else if (sign === "(") {
      if (!wantsValue)
        return false;
      open++;
    } else if (sign === ")") {
      if (wantsValue || open-- === 0)
        return false;
    } else if (sign && wantsValue) {
      if (!["!", "+", "-"].includes(sign))
        return false;
    } else if (sign) {
      if (sign === "!")
        return false;
      wantsValue = true;
    }
  }
  return !wantsValue && open === 0;
}

/**
 * WHEEL puts the variables in front of the condition. A value with a quotation mark ended its string
 * there, and the rest of it ran as part of the program.
 * @param {object} env - variables; names that JavaScript cannot have are left out
 * @returns {string} one line each
 */
export function declarations(env) {
  return Object.entries(env).filter(([key])=>{
    return /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(key);
  })
    .map(([key, value])=>{ return `let ${key}=${JSON.stringify(String(value))};\n`; })
    .join("");
}

const CLOSED = ["constructor", "prototype", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"];

/**
 * In a template every value led to its constructor, and from there to any program code. These names
 * have no value any more. Call it once; it holds for all templates of the process.
 * @param {object} nunjucks - the module
 */
export function closeTemplates({ runtime }) {
  const { memberLookup, contextOrFrameLookup } = runtime;
  if (memberLookup.closed)
    return;
  runtime.memberLookup = (object, name)=>{
    //made a string once, so that what is checked is what is looked up
    const key = typeof name === "number" ? name : String(name);
    return CLOSED.includes(key) ? undefined : memberLookup(object, key);
  };
  runtime.memberLookup.closed = true;
  runtime.contextOrFrameLookup = (context, frame, name)=>{
    return CLOSED.includes(name) ? undefined : contextOrFrameLookup(context, frame, name);
  };
}
