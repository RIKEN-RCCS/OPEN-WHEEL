/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
import assert from "node:assert/strict";
import { PersonMessages } from "../../../app/mcp/collab_core/personMessages.js";
import { bumpRevision, onPersonEdit } from "../../../app/mcp/revision.js";

describe("messages between a person and the AI agent", ()=>{
  const box = [{ id: "c1", name: "check" }, { id: "c2", name: "analyze" }];

  it("an agent gets each message once, with the boxed components", ()=>{
    const m = new PersonMessages();
    m.add("p1", { text: " swap these ", components: box });
    const news = m.news("p1");
    assert.deepEqual(news.messages.map((e)=>{
      return [e.text, e.components];
    }), [["swap these", box]]);
    assert.match(news.message, /pointer, not as a limit: consider the whole workflow/);
    m.add("p1", { text: "only words" });
    assert.doesNotMatch(m.news("p1").message, /components/);
    assert.equal(m.news("p1"), null);
  });

  it("an added file or a moved box is not a change of the graph that an agent waits for", ()=>{
    const root = "/no/such/project/of/this/test";
    const heard = [];
    onPersonEdit((id, revision)=>{
      if (id === root)
        heard.push(revision);
    });
    bumpRevision(root, "uploadFile", {});
    bumpRevision(root, "updateComponentPos", {});
    assert.deepEqual(heard, []);
    bumpRevision(root, "addLink", {});
    assert.equal(heard.length, 1);
  });

  it("a message goes to one agent only, so that no request is carried out twice", ()=>{
    const given = [];
    const m = new PersonMessages({ onGiven: (doc, numbers)=>{
      given.push([doc, numbers]);
    } });
    m.add("p1", { text: "a" });
    assert.equal(m.news("p2"), null);
    assert.equal(m.news("p1").messages.length, 1);
    assert.equal(m.news("p1"), null);
    assert.deepEqual(given, [["p1", [1]]]);
  });

  it("two agents wait: one gets the message, the other goes on waiting", async ()=>{
    const m = new PersonMessages();
    const waits = [m.wait("p1", { timeoutMs: 1000 }), m.wait("p1", { timeoutMs: 30 })];
    m.add("p1", { text: "once" });
    assert.equal((await waits[0]).messages.length, 1);
    assert.equal(await waits[1], null);
  });

  it("attached files go to the agent with the way to read them, and are a message without words", ()=>{
    const m = new PersonMessages();
    const file = { component_id: "root", filename: "chat_files/rain.csv", bytes: 13 };
    m.add("p1", { text: "", files: [file] });
    assert.deepEqual(m.talk("p1").talk[0].files, [file]);
    const news = m.news("p1");
    assert.deepEqual(news.messages[0].files, [file]);
    assert.match(news.message, /component_read_file/);
    m.add("p1", { text: "no file" });
    assert.doesNotMatch(m.news("p1").message, /component_read_file/);
    assert.throws(()=>{
      m.add("p1", { text: "too many", files: Array(11).fill(file) });
    }, { code: "TOO_MANY_FILES" });
  });

  it("a box without words is a message, nothing at all is not", ()=>{
    const m = new PersonMessages();
    m.add("p1", { text: "", components: box });
    assert.equal(m.news("p1").messages[0].components.length, 2);
    assert.throws(()=>{
      m.add("p1", { text: "  ", components: [] });
    }, { code: "EMPTY_MESSAGE" });
  });

  it("limits: length of the text, number of components", ()=>{
    const m = new PersonMessages();
    assert.throws(()=>{
      m.add("p1", { text: "x".repeat(1001) });
    }, { code: "MESSAGE_TOO_LONG" });
    assert.throws(()=>{
      m.add("p1", { text: "x", components: Array(101).fill(box[0]) });
    }, { code: "TOO_MANY_COMPONENTS" });
  });

  it("keeps every message until an agent has it, and refuses one more than it can keep", ()=>{
    const m = new PersonMessages();
    const texts = Array.from({ length: 100 }, (_, i)=>{
      return `request ${i}`;
    });
    for (const text of texts)
      m.add("p1", { text });
    assert.throws(()=>{
      m.add("p1", { text: "one more" });
    }, { code: "TOO_MANY_WAITING" });
    assert.equal(m.talk("p1").talk.length, 100, "the refused message is not shown as sent");
    assert.deepEqual(m.news("p1").messages.map((e)=>{
      return e.text;
    }), texts);
    m.add("p1", { text: "one more" });
    assert.deepEqual(m.news("p1").messages.map((e)=>{
      return e.text;
    }), ["one more"]);
  });

  it("a waiting agent is woken by the next message, or told that none came", async ()=>{
    const m = new PersonMessages();
    const waiting = m.wait("p1", { timeoutMs: 1000 });
    m.add("p1", { text: "go on" });
    assert.equal((await waiting).messages[0].text, "go on");
    assert.equal(await m.wait("p1", { timeoutMs: 5 }), null);
  });

  it("a question is answered with one of its options, by the first click only", async ()=>{
    const shown = [];
    const m = new PersonMessages({ onQuestion: (doc, q)=>{
      shown.push([doc, q?.question ?? null]);
    } });
    const answer = m.ask("a", "p1", { question: "Which order?", options: ["A-B-C", "A-C-B"], timeoutMs: 1000 });
    const { id } = m.open("p1");
    assert.equal(m.answer("p1", id, 2), false);
    assert.equal(m.answer("p1", "other", 1), false);
    assert.equal(m.answer("p1", id, 1), true);
    assert.equal(m.answer("p1", id, 0), false);
    assert.deepEqual(await answer, { answered: true, choice: 1, option: "A-C-B" });
    assert.deepEqual(shown, [["p1", "Which order?"], ["p1", null]]);
  });

  it("one question at a time, 2 to 4 options, and it closes by itself", async ()=>{
    const m = new PersonMessages();
    assert.throws(()=>{
      m.ask("a", "p1", { question: "?", options: ["one"] });
    }, { code: "BAD_OPTIONS" });
    const first = m.ask("a", "p1", { question: "?", options: ["1", "2"], timeoutMs: 5 });
    assert.throws(()=>{
      m.ask("b", "p1", { question: "?", options: ["1", "2"] });
    }, { code: "QUESTION_OPEN" });
    assert.deepEqual(await first, { answered: false, reason: "timeout" });
    assert.equal(m.open("p1"), null);
  });

  it("a call that was given up takes neither a message nor the place of a question", async ()=>{
    const m = new PersonMessages();
    const c = new AbortController();
    const waiting = m.wait("p1", { timeoutMs: 1000, signal: c.signal });
    const q = m.ask("a", "p1", { question: "?", options: ["1", "2"], timeoutMs: 1000, signal: c.signal });
    c.abort();
    assert.equal(await waiting, null);
    assert.deepEqual(await q, { answered: false, reason: "cancelled" });
    m.add("p1", { text: "later" });
    assert.equal(m.open("p1"), null);
    assert.equal(await m.wait("p1", { timeoutMs: 5, signal: c.signal }), null);
    assert.equal(m.news("p1").messages[0].text, "later");
  });

  it("an agent that leaves takes its question with it", async ()=>{
    const m = new PersonMessages();
    const q = m.ask("a", "p1", { question: "?", options: ["1", "2"], timeoutMs: 1000 });
    m.forget("a");
    assert.deepEqual(await q, { answered: false, reason: "agent left" });
    assert.equal(m.open("p1"), null);
  });

  it("keeps what both sides said for the screen, in order", async ()=>{
    const heard = [];
    const m = new PersonMessages({ onTalk: (doc, entry)=>{
      heard.push([doc, entry.from, entry.text]);
    } });
    m.add("p1", { text: "swap these", components: box });
    m.say("p1", " done ");
    const asked = m.ask("a", "p1", { question: "And this?", options: ["yes", "no"], timeoutMs: 1000 });
    m.answer("p1", m.open("p1").id, 1);
    await asked;
    const said = [["person", "swap these"], ["ai", "done"], ["ai", "And this?"], ["person", "no"]];
    assert.deepEqual(m.talk("p1").talk.map((e)=>{
      return [e.from, e.text];
    }), said);
    assert.deepEqual(heard, said.map((e)=>{
      return ["p1", ...e];
    }));
    assert.deepEqual(m.talk("p2"), { talk: [], given: 0 });
    assert.throws(()=>{
      m.say("p1", " ");
    }, { code: "EMPTY_MESSAGE" });
  });

  it("takes the person's own words as the answer to an open question, once", async ()=>{
    const m = new PersonMessages();
    const other = m.wait("p1", { timeoutMs: 20 });
    const asked = m.ask("a", "p1", { question: "?", options: ["1", "2"], timeoutMs: 1000 });
    m.add("p1", { text: "neither, use this", components: box });
    const got = await asked;
    assert.deepEqual([got.answered, got.choice, got.own_words.messages[0].text], [true, null, "neither, use this"]);
    assert.equal(m.open("p1"), null);
    assert.equal(m.news("p1"), null);
    assert.equal(await other, null);
  });

  it("calls a waiting agent once after the person has edited and paused, if it asked for that", async ()=>{
    const m = new PersonMessages({ quietMs: 20 });
    const onlyMessages = m.wait("p1", { timeoutMs: 80 });
    const alsoEdits = m.wait("p1", { timeoutMs: 1000, orEdit: true });
    m.edited("p1", 7);
    m.edited("p1", 8);
    assert.deepEqual(await alsoEdits, { edited: true, revisions: [7, 8] });
    assert.equal(await m.wait("p1", { timeoutMs: 40, orEdit: true }), null);
    assert.equal(await onlyMessages, null);
  });

  it("offers next steps, takes a click as a message, and withdraws them at the next edit", ()=>{
    const shown = [];
    const m = new PersonMessages({ onSuggestions: (doc, offer)=>{
      shown.push(offer?.labels ?? null);
    } });
    m.suggest("p1", ["a", "b"]);
    const { id } = m.suggested("p1");
    assert.equal(m.take("p1", id, 2), null);
    assert.equal(m.take("p1", id, 1), 1);
    assert.equal(m.news("p1").messages[0].text, "b");
    assert.equal(m.take("p1", id, 0), null);
    m.suggest("p1", ["c"]);
    m.edited("p1");
    assert.equal(m.suggested("p1"), null);
    assert.deepEqual(shown, [["a", "b"], null, ["c"], null]);

    for (const bad of [[], ["1", "2", "3", "4"], [" "]]) {
      assert.throws(()=>{
        m.suggest("p1", bad);
      }, { code: "BAD_SUGGESTIONS" });
    }
  });
});
