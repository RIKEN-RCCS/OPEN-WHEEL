/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//dev server of the component gallery for the T3 tests (playwright-ct.config.js starts it)
//With WHEEL_COVERAGE=1 the client code is instrumented as in the build for T4 (client/vite.config.ts).
//Run it with NODE_ENV=production, so that the .vue files are compiled as in that build and the coverage of T3
//can be merged with that of the client in T4 (coverage-tools/README.md). Vue then reports no warnings, so
//that the tests are run once more without it to check them.
import { resolve } from "node:path";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vuetify, { transformAssetUrls } from "vite-plugin-vuetify";

const clientDir = resolve(import.meta.dirname, "../../client");
const clientSrc = resolve(clientDir, "src");

export default defineConfig(async ()=>{
  const coverage = Boolean(process.env.WHEEL_COVERAGE);
  const plugins = [vue({ template: { transformAssetUrls } }), vuetify()];
  if (coverage) {
    const istanbul = (await import("vite-plugin-istanbul")).default;
    plugins.push(istanbul({
      cwd: clientDir,
      include: "src/**/*",
      extension: [".js", ".ts", ".vue"],
      requireEnv: false,
      forceBuildInstrument: true
    }));
  }
  return {
    root: resolve(import.meta.dirname, "gallery"),
    plugins,
    resolve: {
      alias: { "@": clientSrc }
    },
    server: {
      fs: { allow: [resolve(import.meta.dirname, "../..")] }
    }
  };
});
