/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
"use strict";
// preloaded (NODE_OPTIONS=--require) into the node processes of the coverage containers (compose.coverage.yml).
// The WHEEL server writes its V8 coverage (NODE_V8_COVERAGE) when it receives SIGUSR2. Node writes it
// by itself only at a normal exit, and the server is killed when the container stops.
// The server writes its PID to <NODE_V8_COVERAGE>/wheel.pid, so that the coverage can be requested by
//   docker exec wheel sh -c 'kill -USR2 $(cat /wheel-coverage/server/wheel.pid)'
const fs = require("fs");
const path = require("path");
const v8 = require("v8");

const entry = process.argv[1] || "";
const dir = process.env.NODE_V8_COVERAGE;
if (dir && /app[\\/]index(\.js)?$/.test(entry)) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "wheel.pid"), String(process.pid));
  process.on("SIGUSR2", () => {
    v8.takeCoverage();
  });
}
