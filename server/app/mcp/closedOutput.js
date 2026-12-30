/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Keep serving when nobody reads the server's console output any more.
 *
 * Once the reader of stdout or stderr has gone (closed terminal, ended supervisor or pipe), every
 * console line fails with EPIPE. Without a listener the stream error is an uncaught exception,
 * index.js logs that to the console again, and so on without end: one CPU core is busy, memory
 * grows until the machine has none left, and the file log stops. A listener ends the circle. The
 * log file and the log screen go on as before.
 */
import { getLogger } from "../logSettings.js";

export function survivesClosedOutput(streams = [process.stdout, process.stderr]) {
  let reported = false;
  for (const stream of streams) {
    stream.on("error", (err)=>{
      if (reported)
        return;
      reported = true;
      getLogger().warn(`console output is closed (${err.code}); logging continues in the log file`);
    });
  }
}
