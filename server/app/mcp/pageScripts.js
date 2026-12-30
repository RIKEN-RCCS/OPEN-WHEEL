/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//The status of the SSH signer and the link to the MCP tokens on WHEEL's own pages. The server adds
//their script while it sends a page, and only when the feature is on. Otherwise the built page is
//sent as it is, so a WHEEL without these features asks for nothing of ours.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fromThisMachine } from "./localOnly.js";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const scripts = new Map();

/**
 * @param {string} src - address of the script, relative to the page
 * @param {string[]} pages - names of the pages that load it
 */
export function addPageScript(src, pages) {
  for (const page of pages) {
    scripts.set(page, (scripts.get(page) ?? new Set()).add(src));
  }
}

/**
 * Send one of WHEEL's built pages.
 * @param {object} req - request
 * @param {object} res - response
 * @param {string} page - home, workflow or remotehost
 * @param {string} [dir] - folder of the built pages
 */
export function sendPage(req, res, page, dir = publicDir) {
  const file = path.join(dir, `${page}.html`);
  //the scripts are refused to other machines (localOnly.js): do not let their pages ask
  if (!scripts.has(page) || !fromThisMachine(req)) {
    res.sendFile(file);
    return;
  }
  const tags = [...scripts.get(page)].map((src)=>{
    return `<script type="module" src="${src}"></script>\n  `;
  });
  const html = fs.readFileSync(file, "utf8");
  res.set("Cache-Control", "no-cache").type("html")
    .send(html.replace("</body>", ()=>{
      return `${tags.join("")}</body>`;
    }));
}

/**
 * The same pages by their file name; WHEEL opens remotehost.html in this way.
 * @param {object} router - WHEEL's router, before its static files
 */
export function mountPages(router) {
  for (const page of ["home", "workflow", "remotehost"]) {
    router.get(`/${page}.html`, (req, res)=>{
      sendPage(req, res, page);
    });
  }
}
