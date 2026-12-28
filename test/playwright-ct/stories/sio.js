/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
/*global window*/
//replace the requests to the server (SIO.emitGlobal) in a story.
//handlers[event](...args) returns the reply that is given to the callback of the request.
//Every request is recorded in window.sioRequests ([event, ...args without the callback]).
import SIO from "@/lib/socketIOWrapper.js";

/**
 * install a fake emitGlobal
 * @param {object} handlers - map from event name to a function that returns the reply
 * @returns {() => void} function to restore the original emitGlobal
 */
export function fakeServer(handlers) {
  const original = SIO.emitGlobal;
  window.sioRequests = [];
  SIO.emitGlobal = (event, ...args)=>{
    const cb = args.findLast((e)=>{
      return typeof e === "function";
    });
    window.sioRequests.push([event, ...args.filter((e)=>{
      return typeof e !== "function";
    })]);
    if (typeof handlers[event] === "function") {
      const reply = handlers[event](...args);
      if (typeof cb === "function") {
        cb(reply);
      }
    }
  };
  return ()=>{
    SIO.emitGlobal = original;
  };
}
