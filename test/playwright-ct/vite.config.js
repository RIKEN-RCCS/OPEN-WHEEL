/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * Copyright (c) Research Institute for Information Technology(RIIT), Kyushu University. All rights reserved.
 * See License in the project root for the license information.
 */
//dev server of the component gallery for the T3 tests (playwright-ct.config.js starts it)
import { resolve } from "node:path";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vuetify, { transformAssetUrls } from "vite-plugin-vuetify";

const clientSrc = resolve(import.meta.dirname, "../../client/src");

export default defineConfig({
  root: resolve(import.meta.dirname, "gallery"),
  plugins: [vue({ template: { transformAssetUrls } }), vuetify()],
  resolve: {
    alias: { "@": clientSrc }
  },
  server: {
    fs: { allow: [resolve(import.meta.dirname, "../..")] }
  }
});
