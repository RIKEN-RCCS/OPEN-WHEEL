/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Which connections a person cut or made with the mouse. The screen removes "all links of a component",
 * so the links are read before they are gone: an AI agent needs the old and the new ones to find
 * other places that are built the same way.
 */
import { getComponentDir, readComponentJson } from "../core/componentJsonIO.js";

const read = async (root, id)=>{
  return readComponentJson(await getComponentDir(root, id, true));
};

/**@returns {Promise<Array<{src: string, dst: string, isElse: boolean}>>} every link into and out of a component */
export async function linksOf(root, id) {
  const { previous = [], next = [], else: otherwise = [] } = await read(root, id);
  const into = await Promise.all(previous.map(async (src)=>{
    const { else: elseOfSrc } = await read(root, src);
    return { src, dst: id, isElse: Boolean(elseOfSrc?.includes(id)) };
  }));
  return [...into,
    ...next.map((dst)=>{
      return { src: id, dst, isElse: false };
    }),
    ...otherwise.map((dst)=>{
      return { src: id, dst, isElse: true };
    })];
}

/**@returns {Promise<Array<object>>} every file link that ends in one file of a component */
export async function fileLinksOf(root, id, name, fromChildren) {
  const { inputFiles, outputFiles } = await read(root, id);
  const file = (fromChildren ? outputFiles : inputFiles)?.find((e)=>{
    return e.name === name;
  });
  return ((fromChildren ? file?.origin : file?.src) ?? []).map(({ srcNode, srcName })=>{
    return { srcNode, srcName, dstNode: id, dstName: name };
  });
}

const CUT = ["removeLink", "removeAllLink", "removeFileLink"];
const MADE = ["addLink", "addFileLink"];

/**
 * the connections in entries of the change log
 * @param {Array<object>} entries - of RevisionLog
 * @returns {Array<object>} - {change: "removed"|"added", src, dst, isElse} or, for files, {change, srcNode, srcName, dstNode, dstName}
 */
export function connectionsIn(entries) {
  return entries.filter(({ op, detail })=>{
    return detail && [...CUT, ...MADE].includes(op);
  }).flatMap(({ op, detail })=>{
    const change = CUT.includes(op) ? "removed" : "added";
    return (detail.removed ?? [detail]).map((link)=>{
      return { change, ...link };
    });
  });
}
