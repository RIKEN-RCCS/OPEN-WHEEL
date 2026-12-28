import { describe, it, expect } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const fixtureDir = resolve(import.meta.dirname, "fixtures");

describe("test fixtures", ()=>{
  it("components.json matches the server's componentFactory (run `npm run gen:fixtures -w client` if not)", async ()=>{
    const dir = await mkdtemp(join(tmpdir(), "wheel-fixture-check-"));
    try {
      const generated = join(dir, "components.json");
      await promisify(execFile)(process.execPath, [join(fixtureDir, "generateComponents.js"), generated]);
      const expected = JSON.parse(await readFile(generated, "utf-8"));
      const committed = JSON.parse(await readFile(join(fixtureDir, "components.json"), "utf-8"));
      expect(committed).toEqual(expected);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);
});
