/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//A text editor that is open keeps the text it was opened with. Give it what an AI agent has written since,
//or the next input of the person would put the old text back.
import path from "node:path";
import fs from "fs-extra";
import { getSio } from "../core/global.js";

/**
 * Call inside the edit queue, after the batch has succeeded.
 * @param {string} root - project's root path
 * @param {object[]} results - results of the batch's operations
 */
export async function tellScreensOfFiles(root, results) {
  const files = new Set(results.filter(({ op })=>{
    return op === "write_file";
  }).map(({ file })=>{
    return path.resolve(root, file);
  }));
  for (const file of files) {
    //a later operation of the batch can have moved or removed it
    const content = await fs.readFile(file, "utf8").catch(()=>{
      return null;
    });
    if (content !== null)
      getSio()?.to(root)
        .emit("fileWritten", { dirname: path.dirname(file), filename: path.basename(file), content });
  }
}
