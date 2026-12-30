/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//WHEEL's own start (npm start, its Docker image) listens for other machines. What we added for AI
//agents and for the SSH key in the browser answers this machine only, unless
//WHEEL_AI_REMOTE_ACCESS=1 allows more.
import net from "node:net";
import path from "node:path";

const loopback = new net.BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

/**By the address of the connection itself. A header such as X-Forwarded-For can say anything. */
export function fromThisMachine(req) {
  if (process.env.WHEEL_AI_REMOTE_ACCESS === "1")
    return true;
  const address = (req.socket?.remoteAddress ?? "").replace(/^::ffff:(?=\d+\.)/i, "");
  const family = net.isIP(address);
  return family !== 0 && loopback.check(address, family === 6 ? "ipv6" : "ipv4");
}

const ours = ["mcp", "host-review", "mcp-token", "signer", "agent-relay"];

/**Mounted before all of them. The WebSocket of the signer asks fromThisMachine by itself. */
export function mountLocalOnly(app, baseURL = "/") {
  app.use(ours.map((name)=>{
    return path.posix.join(baseURL || "/", name);
  }), (req, res, next)=>{
    if (fromThisMachine(req))
      return next();
    return res.status(403).json({ error: "Only from the machine that runs WHEEL (WHEEL_AI_REMOTE_ACCESS)" });
  });
}
