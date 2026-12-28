import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";
import vuetify from "vite-plugin-vuetify";

//T2 client tests: Vue components in a simulated DOM (happy-dom), no browser (documentMD/design/testing.md)
export default defineConfig({
  plugins: [vue(), vuetify()],
  resolve: {
    alias: { "@": resolve(import.meta.dirname, "src") }
  },
  test: {
    environment: "happy-dom",
    environmentOptions: {
      happyDOM: {
        //components inject <script> tags (e.g. socketio-file-upload's client); do not fetch them
        settings: { disableJavaScriptFileLoading: true, handleDisabledFileLoadingAsSuccess: true }
      }
    },
    include: ["test/**/*.test.js"],
    setupFiles: ["./test/helpers/setup.js"],
    server: { deps: { inline: ["vuetify"] } },
    css: false,
    restoreMocks: true
  }
});
