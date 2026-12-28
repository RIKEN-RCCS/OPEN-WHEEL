import { describe, it, expect } from "vitest";
import { removeItem, _getActiveItem } from "@/components/common/fileTreeUtils.js";
import { removeFromArray } from "@/lib/clientUtility.js";
import { isValidName, isValidInputFilename } from "@/lib/utility.js";
import { getComponentIcon } from "@/lib/utils.js";
import loadComponentDefinition from "@/lib/componentDefinision.js";

//helper functions of the client which the old E2E ran through the screens

describe("file tree of the file browser", ()=>{
  /**
   * tree with a file in a sub directory
   * @returns {object[]} - tree items
   */
  function tree() {
    return [
      { id: "a", name: "a" },
      { id: "dir", name: "dir", children: [{ id: "dir/b", name: "b" }, { id: "dir/c", name: "c" }] }
    ];
  }
  it("removes an item in a sub directory", ()=>{
    const items = tree();
    expect(removeItem(items, "dir/b")).toBe(true);
    expect(items[1].children.map((e)=>{
      return e.id;
    })).toEqual(["dir/c"]);
  });
  it("removes an item at the top", ()=>{
    const items = tree();
    expect(removeItem(items, "a")).toBe(true);
    expect(items.map((e)=>{
      return e.id;
    })).toEqual(["dir"]);
  });
  it("finds the active item in a sub directory", ()=>{
    expect(_getActiveItem(tree(), "dir/c")).toEqual({ id: "dir/c", name: "c" });
    expect(_getActiveItem(tree(), "none")).toBeNull();
  });
});

describe("removeFromArray", ()=>{
  it("removes the element and returns its index", ()=>{
    const array = [{ id: 1 }, { id: 2 }];
    expect(removeFromArray(array, { id: 2 }, "id")).toBe(1);
    expect(array).toEqual([{ id: 1 }]);
    expect(removeFromArray(array, { id: 3 }, "id")).toBe(-1);
    expect(array).toEqual([{ id: 1 }]);
  });
});

describe("name check", ()=>{
  it("rejects a name with a character which is not allowed", ()=>{
    expect(isValidName("a b")).toBe(false);
    expect(isValidName("a.b")).toBe(false);
    expect(isValidName("a_b-c")).toBe(true);
    expect(isValidInputFilename("a b")).toBe(false);
    expect(isValidInputFilename("dir/a.txt")).toBe(true);
  });
});

describe("icon of a component", ()=>{
  const definitions = loadComponentDefinition();
  it.each([
    ["task", "localhost", true, "taskAndUsejobscheluler"],
    ["task", "localhost", false, "task"],
    ["task", "remote", true, "remotetaskAndUsejobscheluler"],
    ["task", "remote", false, "remotetask"],
    ["storage", "remote", false, "remotestorage"],
    ["storage", "localhost", false, "storage"],
    ["workflow", undefined, false, "workflow"]
  ])("%s on %s (job scheduler %s) uses the icon of %s", (type, host, useJobScheduler, expected)=>{
    expect(getComponentIcon(type, host, useJobScheduler)).toBe(definitions[expected].img);
  });
});
