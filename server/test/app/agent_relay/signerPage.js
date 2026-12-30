/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import { strict as assert } from "assert";
import { startRelayServer } from "../../../app/agent_relay/core/relay_server.mjs";

describe("the signer page", ()=>{
  const confirmBox = async (options)=>{
    const relay = await startRelayServer({ port: 0, ...options });
    try {
      const page = await (await fetch(relay.signerUrl)).text();
      return /<input id="confirm"[^>]*>/.exec(page)[0];
    } finally {
      await relay.close();
    }
  };
  it("starts with the confirmation of every signature when the server asks for it", async ()=>{
    assert.match(await confirmBox({ confirmSignatures: true }), / checked /);
  });
  it("leaves the confirmation to the person otherwise", async ()=>{
    assert.doesNotMatch(await confirmBox({}), /checked/);
  });
});
