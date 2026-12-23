import { existsSync } from "fs";
import { join } from "path";
import type { Plugin } from "vite";
import { MDX_PAGE_PATH } from "./mdx-protocol";

export const MDX_COMPONENTS_ID = "virtual:plan-mdx-components";
const ENTRY_PREFIX = "virtual:plan-mdx-entry/";

interface Entry {
  file: string;
  css: string | null;
}

const entryId = (entry: Entry) =>
  ENTRY_PREFIX + Buffer.from(JSON.stringify(entry)).toString("base64url");
const parseEntry = (id: string): Entry =>
  JSON.parse(
    Buffer.from(id.slice(ENTRY_PREFIX.length), "base64url").toString(),
  );

/** The `mdx-components` file Next and @next/mdx define shared components in. */
function componentsFile(root: string): string | null {
  for (const dir of [root, join(root, "src")])
    for (const ext of ["tsx", "ts", "jsx", "js"]) {
      const file = join(dir, `mdx-components.${ext}`);
      if (existsSync(file)) return file;
    }
  return null;
}

function componentsModule(root: string): string {
  const file = componentsFile(root);
  if (!file) return `export const useMDXComponents = () => ({});`;
  return `import * as shared from ${JSON.stringify(file)};
const read = shared.useMDXComponents;
if (!read) console.error(${JSON.stringify(`${file} doesn't export useMDXComponents, so its shared components aren't available here.`)});
export const useMDXComponents = () => (read ? read({}) : {});`;
}

const entryModule = ({ file, css }: Entry) => `
import { Component, createElement } from "react";
import { createRoot } from "react-dom/client";
import { useMDXComponents } from ${JSON.stringify(MDX_COMPONENTS_ID)};
${css ? `import ${JSON.stringify(css)};` : ""}

const Failure = ({ error }) =>
  createElement("pre", { className: "plan-mdx-error" }, String(error?.message ?? error));

class Boundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    const { error } = this.state;
    return error ? createElement(Failure, { error }) : this.props.children;
  }
}

const Page = ({ content: Content }) =>
  createElement(Content, { components: useMDXComponents() });

const root = createRoot(document.getElementById("root"));
import(${JSON.stringify(file)}).then(
  (m) => root.render(createElement(Boundary, null, createElement(Page, { content: m.default }))),
  (error) => root.render(createElement(Failure, { error })),
);
`;

/** Body rules sit in a layer, so any rule in the project's stylesheet wins. */
const page = (entry: Entry) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
@layer plan-preview {
  body { margin: 0; ${entry.css ? "" : "font: 16px/1.6 system-ui, sans-serif;"} }
  img { max-width: 100%; }
}
#root { box-sizing: border-box; max-width: 76ch; margin: 0 auto; padding: 32px; }
.plan-mdx-error { white-space: pre-wrap; font: 13px/1.5 ui-monospace, monospace; color: #b42318; }
</style>
</head>
<body>
<div id="root"></div>
<script type="module" src="/@id/${entryId(entry)}"></script>
</body>
</html>`;

export function mdxPagePlugin(root: string): Plugin {
  return {
    name: "plan-mdx-page",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const file = url.searchParams.get("file");
        if (!url.pathname.startsWith(MDX_PAGE_PATH) || !file) return next();
        server
          .transformIndexHtml(
            url.pathname,
            page({ file, css: url.searchParams.get("css") }),
          )
          .then((html) => {
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(html);
          }, next);
      });
    },
    resolveId(id) {
      if (id === MDX_COMPONENTS_ID || id.startsWith(ENTRY_PREFIX))
        return "\0" + id;
      return null;
    },
    load(id) {
      if (id === "\0" + MDX_COMPONENTS_ID) return componentsModule(root);
      if (id.startsWith("\0" + ENTRY_PREFIX))
        return entryModule(parseEntry(id.slice(1)));
      return null;
    },
  };
}
