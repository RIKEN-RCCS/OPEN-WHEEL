/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//merge the coverage of the client collected by T3 and T4 into one istanbul report (coverage-tools/README.md)
//usage: node coverage-tools/report.js [outputDir]   (default: coverage-output)
//<outputDir>/client/**/*.json  istanbul coverage of the client (an object or an array of objects)
//-> <outputDir>/report/ (coverage-final.json, coverage-summary.json, html) and a summary on stdout
//Paths in the containers (/usr/src/...) are replaced with the paths in this repository.
import path from "path";
import fs from "fs/promises";
import { fileURLToPath, pathToFileURL } from "url";
import libCoverage from "istanbul-lib-coverage";
import libReport from "istanbul-lib-report";
import reports from "istanbul-reports";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const containerRoot = "/usr/src/";

/**
 * replace the path in the container with the path in this repository
 * @param {string} filename - absolute path in the container or in this repository
 * @returns {string} - absolute path in this repository
 */
function toRepoPath(filename) {
  return filename.startsWith(containerRoot) ? path.join(repoRoot, filename.slice(containerRoot.length)) : filename;
}

/**
 * list json files under the directory recursively
 * @param {string} dir - directory to be searched
 * @returns {Promise<string[]>} - absolute paths
 */
async function listJson(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true, recursive: true });
  } catch (e) {
    if (e.code === "ENOENT") {
      return [];
    }
    throw e;
  }
  return entries.filter((e)=>{
    return e.isFile() && e.name.endsWith(".json");
  }).map((e)=>{
    return path.join(e.parentPath, e.name);
  });
}

/**
 * add istanbul coverage data to the map with the paths in this repository
 * @param {object} map - istanbul CoverageMap
 * @param {object} data - istanbul coverage data (file name -> FileCoverage data)
 */
function addIstanbul(map, data) {
  for (const fileCoverage of Object.values(data)) {
    const repoPath = toRepoPath(fileCoverage.path);
    map.merge({ [repoPath]: { ...fileCoverage, path: repoPath } });
  }
}

/**
 * merge the coverage and write the report
 * @param {string} outputDir - directory which contains client/
 */
async function main(outputDir) {
  const map = libCoverage.createCoverageMap({});
  for (const filename of await listJson(path.join(outputDir, "client"))) {
    const data = JSON.parse(await fs.readFile(filename, "utf8"));
    for (const e of Array.isArray(data) ? data : [data]) {
      addIstanbul(map, e);
    }
  }
  const reportDir = path.join(outputDir, "report");
  await fs.rm(reportDir, { recursive: true, force: true });
  const context = libReport.createContext({ dir: reportDir, coverageMap: map, defaultSummarizer: "nested" });
  for (const name of ["json", "json-summary", "html", "text-summary"]) {
    reports.create(name).execute(context);
  }
  console.log(`report: ${pathToFileURL(path.join(reportDir, "index.html"))}`);
}

await main(path.resolve(process.argv[2] || "coverage-output"));
