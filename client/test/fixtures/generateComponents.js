//generate components.json from the server's componentFactory, so that client tests use the real component shapes.
//usage: node test/fixtures/generateComponents.js [output file]   (default: components.json next to this script)
//test/fixtures.test.js checks that the committed file is up to date.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const output = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, "components.json");

//loading the server code runs db.js, which reads and rewrites config files under $HOME/.wheel.
//point HOME and WHEEL_CONFIG_DIR at a temporary directory so that the user's settings are never touched.
const home = await mkdtemp(join(tmpdir(), "wheel-fixture-"));
process.env.HOME = home;
process.env.WHEEL_CONFIG_DIR = home;
process.env.WHEEL_USE_HTTP = "1"; //otherwise db.js requires server.key / server.crt in the config directory

try {
  const { componentFactory } = await import("../../../server/app/core/workflowComponent.js");
  const types = ["task", "if", "workflow", "PS", "for", "while", "foreach", "source", "viewer", "storage", "hpciss", "hpcisstar", "stepjob", "stepjobTask", "bulkjobTask", "break", "continue"];
  const fixed = { ID: null, parent: null, pos: { x: 0, y: 0 } };
  const components = {};
  for (const type of types) {
    const component = componentFactory(type, { x: 0, y: 0 }, null);
    components[component.type] = { ...JSON.parse(JSON.stringify(component)), ...fixed };
  }
  await writeFile(output, `${JSON.stringify(components, null, 2)}\n`);
} finally {
  await rm(home, { recursive: true, force: true });
}
process.exit(0);
