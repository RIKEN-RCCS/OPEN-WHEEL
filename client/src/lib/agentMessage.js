/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
//as in server/app/mcp/collab_core/personMessages.js
export const MAX_TEXT = 1000;
const SAME = "つなぎ直した所と似た所も、同じように直してください。";

/**
 * the request to correct similar places as well, with what the person has written
 * @param {string} text - the person's own words, may be empty
 * @returns {string|null} - null if both together are too long: the end is often the exception, so nothing is cut
 */
export function sameElsewhere(text) {
  const words = text.trim();
  const request = words ? `${SAME}\n${words}` : SAME;
  return request.length > MAX_TEXT ? null : request;
}
