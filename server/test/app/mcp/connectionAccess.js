/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { strict as assert } from "assert";
import { noninteractive, sshTimeout } from "../../../app/mcp/connectionAccess.js";

describe("how long a login may take while AI support is on", ()=>{
  const host = (more)=>{
    return { id: "h1", name: "h1", host: "example.com", user: "alice", ...more };
  };

  //the signer page asks the person at each login and waits up to 60 s for the answer
  it("should give the person more time than the signer page waits", ()=>{
    assert.ok(sshTimeout(host()) > 60);
  });

  it("should be 120 s, as without AI support", ()=>{
    assert.equal(sshTimeout(host({ readyTimeout: 0 })), 120);
  });

  it("should use the value that the user has set for the host", ()=>{
    assert.equal(sshTimeout(host({ readyTimeout: 2500 })), 3);
  });

  it("should not be longer than 120 s", ()=>{
    assert.equal(sshTimeout(host({ readyTimeout: 600000 })), 120);
  });

  it("should give up early when the host does not answer at all", ()=>{
    assert.ok(noninteractive(host()).sshOpt.includes("-oConnectTimeout=10"));
  });

  it("should leave that time to the value that the user has set", ()=>{
    assert.doesNotMatch(noninteractive(host({ readyTimeout: 30000 })).sshOpt.join(" "), /ConnectTimeout/);
  });
});
