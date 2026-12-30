/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * A small graph for each option of a question to the person: the same components in every picture,
 * with the links that stay, come and go. Drawn by client/src/components/optionPicture.vue.
 */
import path from "node:path";
import { getProjectJson } from "../core/projectJsonFileOperator.js";
import { getComponentDir, readComponentJson } from "../core/componentJsonIO.js";

const same = (a, b)=>{
  return a.from === b.from && a.to === b.to;
};

/**
 * @param {string} root - project root directory
 * @param {Array<{links?: Array<{change: string, src: string, dst: string}>}>} options - options of the question
 * @returns {Promise<null|Array<{nodes: Array<object>, links: Array<object>}>>} - null: no option names a link, or the
 *   components do not lie in one workflow, so that one picture cannot show them
 */
export async function optionPictures(root, options) {
  const ids = [...new Set(options.flatMap(({ links = [] })=>{
    return links.flatMap(({ src, dst })=>{
      return [src, dst];
    });
  }))];
  if (ids.length === 0)
    return null;
  const { componentPath } = await getProjectJson(root);
  const unknown = ids.find((id)=>{
    return !Object.hasOwn(componentPath, id);
  });
  if (unknown)
    throw Object.assign(new Error(`no component ${unknown} in this project`), { code: "NO_SUCH_COMPONENT" });
  const parents = new Set(ids.map((id)=>{
    return path.dirname(componentPath[id]);
  }));
  if (parents.size > 1)
    return null;

  const components = await Promise.all(ids.map(async (id)=>{
    return readComponentJson(await getComponentDir(root, id, true));
  }));
  const nodes = components.map(({ ID, name, pos })=>{
    return { id: ID, name, x: pos?.x ?? 0, y: pos?.y ?? 0 };
  });
  const now = components.flatMap(({ ID, next = [], else: otherwise = [] })=>{
    return [...next, ...otherwise].filter((to)=>{
      return ids.includes(to);
    }).map((to)=>{
      return { from: ID, to };
    });
  });
  return options.map(({ links = [] })=>{
    const wanted = links.map(({ change, src, dst })=>{
      return { from: src, to: dst, change };
    });
    const stays = now.filter((link)=>{
      return !wanted.some((e)=>{
        return same(e, link);
      });
    }).map((link)=>{
      return { ...link, change: "kept" };
    });
    return { nodes, links: [...stays, ...wanted] };
  });
}
