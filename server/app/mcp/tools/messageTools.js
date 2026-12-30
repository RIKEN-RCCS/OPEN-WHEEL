/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * Tools with which an agent talks to the person at the WHEEL screen.
 */
import { z } from "zod/v4";
import { optionPictures } from "../optionPictures.js";
import { personMessages, relinkedIn } from "../personMessage.js";
import { ProjectRef as P, projectID, resolveProject, wrap } from "./common.js";

const EDIT_IS_MEANT = "The person has just changed the workflow; \"connections\" are the links they cut and made. "
  + "The change is deliberate and shows what is meant, also where it differs from other places: do not suggest undoing it, "
  + "even if most places look the other way. Think first of places that are built the same way and still have the old links, "
  + "then of what else follows from the change.";

export function registerMessageTools(server, actor) {
  server.registerTool("person_message_wait", {
    description: "Wait until the person at the WHEEL screen writes to you. They can mark components on the graph: \"components\" lists them. Messages also come as person_messages in the answer to any other call on the project, so call this only when you have nothing else to do. Each message is given once. With or_edit you are also called when the person has changed the graph and paused (edited: true, with the links they cut and made): then offer next steps with suggest_next, and wait again.",
    inputSchema: { project: P, timeout_s: z.number().int()
      .min(1)
      .max(600)
      .default(120), or_edit: z.boolean().default(false) }
  }, wrap(async ({ project, timeout_s, or_edit }, { signal })=>{
    const root = resolveProject(project);
    const news = await personMessages.wait(projectID(root), { timeoutMs: timeout_s * 1000, signal, orEdit: or_edit });
    if (news?.edited)
      return { received: false, edited: true, message: EDIT_IS_MEANT, connections: await relinkedIn(root, news.revisions) };
    return news ? { received: true, ...news } : { received: false };
  }));

  server.registerTool("suggest_next", {
    description: "Offer the person at the WHEEL screen up to 3 next steps you foresee, the most likely first, as buttons in the chat window. Use it after they have changed the graph. Say in a few words of their language what you would do, with component names. Offer only steps that you can carry out with these tools. Change nothing yet: a click comes back as their message. They may ignore the buttons, and their next change removes them; so do not ask again.",
    inputSchema: { project: P, steps: z.array(z.string().min(1)
      .max(200)).min(1)
      .max(3) }
  }, wrap(({ project, steps })=>{
    personMessages.suggest(projectID(resolveProject(project)), steps);
    return { shown: true };
  }));

  server.registerTool("say_to_person", {
    description: "Write to the person at the WHEEL screen, in the chat window in which they write to you. Answer their messages here, in their language and in one to three short sentences: say what you changed, or why not. If you need a decision, use ask_person instead.",
    inputSchema: { project: P, text: z.string().min(1)
      .max(1000) }
  }, wrap(({ project, text })=>{
    personMessages.say(projectID(resolveProject(project)), text);
    return { shown: true };
  }));

  server.registerTool("ask_person", {
    description: "Show the person at the WHEEL screen one short question with 2 to 4 options; they answer with one click, or in their own words: then choice is null and own_words holds what they wrote. If the options differ in how components are connected, give each option its links: the person then sees a small graph for each and needs few words. Keep the label short. Ask when the request can be read in more than one way and a wrong guess would cost them work, and before you make up a value that the results depend on (input data, a parameter, a threshold): offer likely values as options instead of assuming one. Otherwise do not ask. Do not ask for confirmation of what they have already said. answered: false means that nobody clicked: do not take it as a yes.",
    inputSchema: {
      project: P,
      question: z.string().min(1)
        .max(1000),
      options: z.array(z.union([z.string().min(1)
        .max(200), z.object({
        label: z.string().min(1)
          .max(200),
        links: z.array(z.object({
          change: z.enum(["added", "removed"]),
          src: z.string().describe("component ID"),
          dst: z.string().describe("component ID")
        })).max(40)
          .optional()
          .describe("what this option would change; leave it out for \"as it is\"")
      })])).min(2)
        .max(4),
      timeout_s: z.number().int()
        .min(5)
        .max(600)
        .default(120)
    }
  }, wrap(async ({ project, question, options, timeout_s }, { signal })=>{
    const root = resolveProject(project);
    const choices = options.map((e)=>{
      return typeof e === "string" ? { label: e } : e;
    });
    const pictures = await optionPictures(root, choices);
    const labels = choices.map(({ label })=>{
      return label;
    });
    return personMessages.ask(actor(), projectID(root), { question, options: labels, pictures, timeoutMs: timeout_s * 1000, signal });
  }));
}
