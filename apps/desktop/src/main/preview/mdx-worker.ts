import { existsSync, readdirSync } from "fs";
import { createRequire } from "module";
import type { AddressInfo } from "net";
import { join } from "path";
import { pathToFileURL } from "url";
import type { InlineConfig, Plugin, PluginOption } from "vite";
import type { MdxWorkerMessage, MdxWorkerOptions } from "./mdx-protocol";
import { mdxPagePlugin, MDX_COMPONENTS_ID } from "./mdx-page-plugin";

const VITE_CONFIG = /^vite\.config\.(js|mjs|cjs|ts|mts|cts)$/;

const options = JSON.parse(process.argv[2]) as MdxWorkerOptions;
const { root, cacheDir } = options;

const reply = (message: MdxWorkerMessage) =>
  process.parentPort.postMessage(message);

function projectRequire(id: string): string | null {
  try {
    return createRequire(join(root, "package.json")).resolve(id);
  } catch {
    return null;
  }
}

/** Set before Vite loads: esbuild's binary can't be spawned from inside asar. */
function pointEsbuildOutsideAsar(): void {
  const vite = createRequire(__filename).resolve("vite");
  if (!vite.includes("app.asar")) return;
  const esbuild = createRequire(vite).resolve("esbuild");
  const binary = createRequire(esbuild).resolve(
    `@esbuild/${process.platform}-${process.arch}/bin/esbuild`,
  );
  process.env.ESBUILD_BINARY_PATH = binary.replace(
    /app\.asar(?!\.unpacked)/,
    "app.asar.unpacked",
  );
}

async function mdxPlugin(): Promise<Plugin> {
  const [{ default: mdx }, { default: frontmatter }, { default: gfm }] =
    await Promise.all([
      import("@mdx-js/rollup"),
      import("remark-frontmatter"),
      import("remark-gfm"),
    ]);
  return {
    ...(mdx({
      providerImportSource: MDX_COMPONENTS_ID,
      remarkPlugins: [frontmatter, gfm],
    }) as Plugin),
    enforce: "pre",
  };
}

const base = (): InlineConfig => ({
  root,
  cacheDir,
  clearScreen: false,
  logLevel: "error",
  appType: "custom",
  server: {
    host: "127.0.0.1",
    port: 0,
    open: false,
    fs: { allow: [cacheDir] },
  },
  optimizeDeps: {
    include: ["react", "react-dom/client", "react/jsx-dev-runtime"],
  },
});

/** The project has its own Vite setup: run that, with that Vite. */
async function projectServer(vitePath: string) {
  const vite = (await import(
    pathToFileURL(vitePath).href
  )) as typeof import("vite");
  const config = base();
  config.server!.fs!.allow!.push(vite.searchForWorkspaceRoot(root));
  const own = await vite.resolveConfig(config, "serve");
  const plugins: PluginOption[] = [mdxPagePlugin(root)];
  if (!own.plugins.some((p) => p.name === "@mdx-js/rollup"))
    plugins.push(await mdxPlugin());
  return vite.createServer({ ...config, plugins });
}

async function bundledServer() {
  pointEsbuildOutsideAsar();
  const [vite, { default: tsconfigPaths }] = await Promise.all([
    import("vite"),
    import("vite-tsconfig-paths"),
  ]);
  const config = base();
  config.server!.fs!.allow!.push(vite.searchForWorkspaceRoot(root));
  return vite.createServer({
    ...config,
    configFile: false,
    // Next's tsconfig says "preserve", which would send raw JSX to the browser.
    esbuild: { jsx: "automatic", jsxDev: true },
    plugins: [
      mdxPagePlugin(root),
      await mdxPlugin(),
      tsconfigPaths({ root, loose: true }),
    ],
  });
}

async function main() {
  if (!projectRequire("react-dom/client") || !projectRequire("react"))
    throw new Error(
      `React isn't installed in ${root}. MDX renders with the project's own React (18 or newer), so install its dependencies first.`,
    );
  const hasConfig = readdirSync(root).some((f) => VITE_CONFIG.test(f));
  const vitePath = hasConfig ? projectRequire("vite") : null;
  if (hasConfig && !vitePath)
    throw new Error(
      `${root} has a Vite config but Vite isn't installed. Install its dependencies first.`,
    );
  const server =
    vitePath && existsSync(vitePath)
      ? await projectServer(vitePath)
      : await bundledServer();
  await server.listen();
  const { port } = server.httpServer!.address() as AddressInfo;
  reply({ ok: true, origin: `http://127.0.0.1:${port}` });
}

main().catch((e: unknown) => {
  reply({ ok: false, error: e instanceof Error ? e.message : String(e) });
});
