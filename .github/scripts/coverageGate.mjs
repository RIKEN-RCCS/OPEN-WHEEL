/* global console, process */
// fail if the tests of a pull request leave more lines or branches unrun than those of its base. The tests of the base are not run again:
// the result of the base which storeCoverage.sh kept in the branch coverage-data is used, or that of its newest
// ancestor which has one
// usage: node .github/scripts/coverageGate.mjs <coverage-summary.json of the pull request> <directory in coverage-data>
// set MAX_INCREASE=<number> to accept an increase up to it (for a coverage which varies from run to run)
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const metrics = ["lines", "branches"];
const dataBranch = "coverage-data";

/**
 * number of the lines or branches which the tests did not run
 * @param {object} summary - istanbul json-summary (only "total" is used)
 * @param {string} name - "lines" or "branches"
 * @returns {number} - total - covered
 */
const uncovered = (summary, name) => {
  const { total, covered } = summary.total?.[name] ?? {};
  if (!Number.isInteger(total) || !Number.isInteger(covered)) {
    throw new TypeError(`no numbers for the coverage of ${name}: total=${total}, covered=${covered}`);
  }
  return total - covered;
};

/**
 * compare the numbers of the lines and branches which the tests did not run. A percentage is not compared:
 * it drops when code run by the tests is deleted, even though nothing becomes untested
 * @param {object} base - istanbul json-summary of the base (only "total" is used)
 * @param {object} head - istanbul json-summary of the pull request
 * @param {number} maxIncrease - increase of each number which is accepted
 * @returns {{rows: object[], increased: string[]}} - numbers of each metric and the metrics whose number increased
 */
export const compareCoverage = (base, head, maxIncrease = 0) => {
  const rows = metrics.map((name) => {
    return { name, before: uncovered(base, name), after: uncovered(head, name), pct: head.total[name].pct };
  });
  return {
    rows,
    increased: rows.filter((e) => {
      return e.after - e.before > maxIncrease;
    }).map((e) => {
      return e.name;
    }),
  };
};

/**
 * find the newest commit which has a stored result
 * @param {string[]} shas - commits, newest first
 * @param {(sha: string) => Promise<object|null>} read - returns the stored summary of the commit, or null
 * @returns {Promise<{sha: string, summary: object}|null>} - the result found, or null
 */
export const findBaseline = async (shas, read) => {
  for (const sha of shas) {
    const summary = await read(sha);
    if (summary !== null) {
      return { sha, summary };
    }
  }
  return null;
};

const git = (...args) => {
  return execFileSync("git", args, { encoding: "utf8" });
};

const readFromBranch = (dir) => {
  git("fetch", "--quiet", "origin", dataBranch);
  const files = new Set(git("ls-tree", "--name-only", "FETCH_HEAD", `${dir}/`).split("\n"));
  return async (sha) => {
    const file = `${dir}/${sha}.json`;
    return files.has(file) ? JSON.parse(git("show", `FETCH_HEAD:${file}`)) : null;
  };
};

const main = async (headFile, dir) => {
  if (!headFile || !dir) {
    throw new Error("usage: coverageGate.mjs <coverage-summary.json> <directory in coverage-data>");
  }
  if (git("ls-remote", "origin", `refs/heads/${dataBranch}`) === "") {
    console.log(`::warning::nothing to compare with: the branch ${dataBranch} does not exist yet`);
    return;
  }
  // the first parent of the merge commit of a pull request is its base
  const shas = git("log", "--first-parent", "--format=%H", "-n", "20", "HEAD^1").split("\n")
    .filter(Boolean);
  const found = await findBaseline(shas, readFromBranch(dir));
  if (found === null) {
    console.log(`::warning::nothing to compare with: no stored coverage of ${dir} for the ${shas.length} newest commits of the base`);
    return;
  }
  const maxIncrease = Number(process.env.MAX_INCREASE || 0);
  if (!Number.isInteger(maxIncrease) || maxIncrease < 0) {
    throw new TypeError(`MAX_INCREASE must be a number of lines or branches: ${process.env.MAX_INCREASE}`);
  }
  const { rows, increased } = compareCoverage(found.summary, JSON.parse(fs.readFileSync(headFile, "utf8")),
    maxIncrease);
  const report = [
    `### lines and branches which the tests did not run (${dir})`,
    `| | base (${found.sha.slice(0, 8)}) | pull request | coverage of the pull request |`,
    "|---|---|---|---|",
    ...rows.map((e) => {
      return `| ${e.name} | ${e.before} | ${e.after} | ${e.pct}% |`;
    }),
    ...(maxIncrease > 0 ? ["", `an increase up to ${maxIncrease} is accepted`] : []),
  ].join("\n");
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  }
  if (increased.length === 0) {
    return;
  }
  const message = `the tests of ${dir} leave more ${increased.join(" and ")} unrun than those of the base`;
  console.log(`::error::${message}`);
  process.exitCode = 1;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(...process.argv.slice(2));
}
