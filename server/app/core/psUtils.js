/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
import fs from "fs-extra";
import path from "path";
import { glob } from "glob";
import { getParamSpacev2 } from "./parameterParser.js";
import { overwriteByRsync } from "./rsync.js";
import { allEnded, fillTemplate } from "../mcp/collab_core/templates.js";
import { within } from "../mcp/collab_core/runPlaces.js";

export const _internal = {
  fs,
  glob,
  nunjucks: { renderString: fillTemplate },
  overwriteByRsync
};

/**
 * get filenames to be scatterd
 * @param {string} templateRoot - path of PS component's "template" directory
 * @param {object} paramSettings - parameter space definition
 * @returns {string []} - array of scatterd filenames
 */
export async function getScatterFilesV2(templateRoot, paramSettings) {
  if (!(Object.prototype.hasOwnProperty.call(paramSettings, "scatter") && Array.isArray(paramSettings.scatter))) {
    return [];
  }
  const srcNames = await Promise.all(
    paramSettings.scatter
      .map((e)=>{
        return _internal.glob(e.srcName, { cwd: templateRoot });
      })
  );
  return Array.prototype.concat.apply([], srcNames);
}

/**
 * rewrite target files by nunjucks
 * @param {string} templateRoot - path of PS component's "template" directory
 * @param {string} instanceRoot - path of PS component's "instance" directory
 * @param {string[]} targetFiles - filenames to be rewritten
 * @param {object} params - parameters for this instance directory
 * @returns {Promise} - resolved when all target files are rewirted
 */
export async function replaceByNunjucks(templateRoot, instanceRoot, targetFiles, params) {
  return allEnded(
    targetFiles.map(async (targetFile)=>{
      const template = (await _internal.fs.readFile(within(templateRoot, path.resolve(templateRoot, targetFile), "read"))).toString();
      const result = await _internal.nunjucks.renderString(template, params);
      return _internal.fs.outputFile(within(instanceRoot, path.resolve(instanceRoot, targetFile), "write"), result);
    })
  );
}

/**
 * scatter files from template directory to instance directory
 * @param {string} templateRoot - path of PS component's "template" directory
 * @param {string} instanceRoot - path of PS component's "instance" directory
 * @param {object} scatterRecipe - "recipe" of scatter file
 * @param {object} params - parameters for this instance directory
 * @param {function} logger - trace log function
 * @param {boolean} useRsync - use rsync or fs.copy
 * @returns {Promise} - resolved when all scattering process is done
 */
export async function scatterFilesV2(templateRoot, instanceRoot, scatterRecipe, params, logger, useRsync) {
  const p = [];
  for (const recipe of scatterRecipe) {
    const srcName = await _internal.nunjucks.renderString(recipe.srcName, params);
    const srces = await _internal.glob(srcName, { cwd: templateRoot });
    const dstDir = Object.prototype.hasOwnProperty.call(recipe, "dstNode") ? path.join(instanceRoot, recipe.dstNode) : instanceRoot;
    const dstName = await _internal.nunjucks.renderString(recipe.dstName, params);
    for (const src of srces) {
      const dst = recipe.dstName.endsWith("/") || recipe.dstName.endsWith("\\") ? path.join(dstDir, dstName.slice(0, -1), src) : path.join(dstDir, dstName);
      logger(`scatter copy ${path.join(templateRoot, src)} to ${dst}`);
      within(templateRoot, path.join(templateRoot, src), "read");
      within(instanceRoot, dst, "write");
      if (useRsync) {
        p.push(_internal.overwriteByRsync(path.join(templateRoot, src), dst));
      } else {
        p.push(_internal.fs.copy(path.join(templateRoot, src), dst, { overwrite: true }));
      }
    }
  }
  return Promise.all(p).catch((err)=>{
    logger("error occurred at scatter", err);
    if (err.code !== "ENOENT" && err.code !== "EEXIST") {
      return Promise.reject(err);
    }
    return true;
  });
}

/**
 * gather files from instance directory to template directory
 * @param {string} templateRoot - path of PS component's "template" directory
 * @param {string} instanceRoot - path of PS component's "instance" directory
 * @param {object} gatherRecipe - "recipe" of gather file
 * @param {object} params - parameters for this instance directory
 * @param {function} logger - trace log function
 * @returns {Promise} - resolved when all gathering process is done
 */
export async function gatherFilesV2(templateRoot, instanceRoot, gatherRecipe, params, logger) {
  const p = [];
  for (const recipe of gatherRecipe) {
    const srcDir = Object.prototype.hasOwnProperty.call(recipe, "srcNode") ? path.join(instanceRoot, recipe.srcNode) : instanceRoot;
    const srcName = await _internal.nunjucks.renderString(recipe.srcName, params);
    const srces = await _internal.glob(srcName, { cwd: srcDir });
    const dstName = await _internal.nunjucks.renderString(recipe.dstName, params);
    for (const src of srces) {
      const dst = recipe.dstName.endsWith("/") || recipe.dstName.endsWith("\\") ? path.join(templateRoot, dstName.slice(0, -1), src) : path.join(templateRoot, dstName);
      logger(`gather copy ${path.join(srcDir, src)} to ${dst}`);
      within(srcDir, path.join(srcDir, src), "read");
      within(templateRoot, dst, "write");
      p.push(_internal.fs.copy(path.join(srcDir, src), dst, { overwrite: true }));
    }
  }
  return Promise.all(p).catch((err)=>{
    logger("error occurred at gather", err);
    if (err.code !== "ENOENT" || err.code === "EEXIST") {
      return Promise.reject(err);
    }
    return true;
  });
}

/**
 * return PS util functions for version 2.
 * @param {object} paramSettings - parameter space definition
 * @returns {Function[]} - functions for PS version 2
 */
export function makeCmd(paramSettings) {
  const params = Object.prototype.hasOwnProperty.call(paramSettings, "params") ? paramSettings.params : paramSettings.target_param;
  if (paramSettings.version === 2) {
    return [getParamSpacev2.bind(null, params), getScatterFilesV2, scatterFilesV2, gatherFilesV2, replaceByNunjucks];
  }
  throw new Error ("PS version 1 is no longer supported");
}
