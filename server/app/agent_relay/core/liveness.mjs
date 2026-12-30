/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Is the signer page still there? A page can go away without a word (laptop asleep, tunnel dead):
 * its connection then stays open on the server for a long time.
 *
 * Every pingMs the relay sends a WebSocket ping; a page that left two in a row unanswered is given
 * up. The browser answers pings by itself and hides them from the page, so a text message
 * {"ping_ms": N} goes with each one: the page notices when they stop (browser/signer.mjs).
 */
export const DEFAULT_PING_MS = 10000;

/**
 * watch one connection until it closes
 * @param ws     the connection, just opened
 * @param pingMs time between two checks
 * @param onLost called once, before the connection is cut
 */
export function watchPage(ws, pingMs, onLost) {
  const check = () => {
    ws.ping();
    ws.send(JSON.stringify({ ping_ms: pingMs }));
  };
  // Two checks, not one: after a long pause of this process the timer runs before the answers
  // that have already arrived are read.
  let unanswered = 0;
  const timer = setInterval(() => {
    if (unanswered >= 2) {
      clearInterval(timer);
      onLost();
      ws.terminate();
      return;
    }
    unanswered++;
    check();
  }, pingMs);
  timer.unref();
  ws.on("pong", () => {
    unanswered = 0;
  });
  ws.on("close", () => {
    clearInterval(timer);
  });
  check();
}
