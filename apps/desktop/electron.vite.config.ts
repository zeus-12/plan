import { createRequire } from "module";
import { resolve } from "path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";

const srcAlias = { "@": resolve(__dirname, "src") };

// micromark's browser entity decoder needs the DOM, which the find-text worker
// lacks; both bundles take the table one so they decode identically.
const entityDecoder = {
  name: "table-entity-decoder",
  enforce: "pre" as const,
  resolveId(source: string, importer: string | undefined) {
    if (source !== "decode-named-character-reference" || !importer) return null;
    return createRequire(importer).resolve(source);
  },
};

export default defineConfig({
  main: {
    resolve: { alias: srcAlias },
    plugins: [externalizeDepsPlugin()],
  },
  preload: {
    resolve: { alias: srcAlias },
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    resolve: {
      alias: {
        ...srcAlias,
        "@plan/shared": resolve(__dirname, "../../shared"),
      },
    },
    plugins: [entityDecoder, react()],
    worker: {
      plugins: () => [entityDecoder],
    },
    css: {
      postcss: resolve(__dirname, "postcss.config.mjs"),
    },
    build: {
      // Electron ships a modern Chromium, so skip legacy transpilation/polyfills.
      target: "esnext",
    },
  },
});
