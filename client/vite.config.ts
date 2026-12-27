/*global __dirname, process*/
import { resolve } from "path";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vuetify, { transformAssetUrls } from "vite-plugin-vuetify";

const root = resolve(__dirname, "src");
const outDir = resolve(__dirname, "../server/app/public");

export default defineConfig(async ({ mode })=>{
  const plugins = [
    vue({
      template: { transformAssetUrls }
    }),
    vuetify()
  ];

  //Only load VueDevTools in development mode
  if (mode === "development") {
    const VueDevTools = (await import("vite-plugin-vue-devtools")).default;
    plugins.push(VueDevTools());
  }

  //instrument the client for code coverage when built with WHEEL_COVERAGE=1
  //(test/coverage-tools/README.md). Default builds are not affected.
  if (process.env.WHEEL_COVERAGE) {
    const istanbul = (await import("vite-plugin-istanbul")).default;
    plugins.push(istanbul({
      cwd: __dirname,
      include: "src/**/*",
      extension: [".js", ".ts", ".vue"],
      requireEnv: false,
      forceBuildInstrument: true
    }));
  }

  return {
    base: "./",
    plugins,
    define: {
      __VUE_PROD_DEVTOOLS__: false
    },
    root,
    build: {
      sourcemap: true,
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: {
          workflow: resolve(root, "workflow.html"),
          viewer: resolve(root, "viewer.html"),
          home: resolve(root, "home.html"),
          remotehost: resolve(root, "remotehost.html"),
          login: resolve(root, "login.html")
        }
      }
    }
  };
});
