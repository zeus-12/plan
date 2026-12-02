import { createRequire } from "module";
import { resolve } from "path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";

const srcAlias = { "@": resolve(__dirname, "src") };

// micromark's browser entity decoder needs the DOM, which the find-text worker
// lacks; both bundles, and dev's pre-bundled deps, take the table one.
const ENTITY_DECODER = "decode-named-character-reference";
const tableDecoder = (importer: string) =>
  createRequire(importer).resolve(ENTITY_DECODER);
const entityDecoder = {
  name: "table-entity-decoder",
  enforce: "pre" as const,
  resolveId(source: string, importer: string | undefined) {
    if (source !== ENTITY_DECODER || !importer) return null;
    return tableDecoder(importer);
  },
};

export default defineConfig({
  main: {
    resolve: { alias: srcAlias },
    // ESM-only, so the CommonJS main bundle can't require() it at runtime.
    plugins: [externalizeDepsPlugin({ exclude: ["@vscode/diff"] })],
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
    optimizeDeps: {
      esbuildOptions: {
        plugins: [
          {
            name: "table-entity-decoder",
            setup(build) {
              build.onResolve(
                { filter: new RegExp(`^${ENTITY_DECODER}$`) },
                (args) => ({ path: tableDecoder(args.importer) }),
              );
            },
          },
        ],
      },
    },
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
