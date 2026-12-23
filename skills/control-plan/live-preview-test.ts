#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for the HTML and MDX file previews.
 *
 *   pnpm -C skills/control-plan exec tsx live-preview-test.ts [--shots dir] [--build] [--keep] [--remember] [--app Plan.app]
 *
 * Builds its own HOME, and installs the fixture packages from npm.
 */

import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, isUp, MOD, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { workspace, writeProjects } from "./src/fixture.ts";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9343;
const DIR = "/tmp/plan-live-preview-fixture";
const flag = (name: string) => process.argv.includes(name);
const shotsArg = process.argv.indexOf("--shots");
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null;

const appArg = process.argv.indexOf("--app");
/** A packaged Plan.app to test instead of the local build. */
const APP = appArg > 0 ? process.argv[appArg + 1] : null;

let failures = 0;
function check(name: string, pass: boolean, detail: unknown = "") {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`,
  );
}

async function poll<T>(
  read: () => Promise<T>,
  ok: (v: T) => boolean,
  ms = 20_000,
) {
  const deadline = Date.now() + ms;
  let last = await read();
  while (!ok(last) && Date.now() < deadline) {
    await sleep(200);
    last = await read();
  }
  return last;
}

async function shot(cdp: Session, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  const res = await cdp.send("Page.captureScreenshot", { format: "png" });
  await writeFile(
    join(SHOTS, `${name}.png`),
    Buffer.from(res.result.data, "base64"),
  );
}

/** Evaluates in the preview page itself, which is its own CDP target. */
async function inPage<T>(
  urlPart: string,
  expression: string,
): Promise<T | null> {
  const list = (await (
    await fetch(`http://127.0.0.1:${PORT}/json`)
  ).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const target = list.find(
    (t) => t.type === "iframe" && t.url.includes(urlPart),
  );
  if (!target) return null;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener("open", r, { once: true });
    ws.addEventListener("error", j, { once: true });
  });
  const reply = new Promise<any>((r) =>
    ws.addEventListener("message", (m) => {
      const data = JSON.parse(String(m.data));
      if (data.id === 1) r(data);
    }),
  );
  ws.send(
    JSON.stringify({
      id: 1,
      method: "Runtime.evaluate",
      params: { expression, awaitPromise: true, returnByValue: true },
    }),
  );
  const res = await Promise.race([reply, sleep(3000).then(() => null)]);
  ws.close();
  return res?.result?.result?.value ?? null;
}

const HTML = `<!doctype html>
<html><head><title>Site</title>
<link rel="stylesheet" href="dist/style.css"><link rel="stylesheet" href="/rooted.css">
<link rel="stylesheet" href="css/absent.css">
<script src="js/classic.js"></script>
<script type="module" src="js/main.js"></script>
</head><body>
<h1>Static site — ünïcode</h1><p id="out">waiting</p><p id="data"></p>
<img id="pic" src="img/dot space.svg" width="80">
<a id="rel" href="sub/">sub page</a> <a id="blank" href="sub/" target="_blank">new window</a>
</body></html>`;

const MDX = `---
title: Hello
---
import { useState } from "react";
import { Counter } from "../components/counter";
import { Aliased } from "@/components/aliased";
import Nested from "./nested.mdx";
import "./page.css";

# MDX page

<Counter start={2} />
<Aliased>**bold** child</Aliased>
<Shared />
<Nested />

| a | b |
| - | - |
| 1 | 2 |

<div id="tw" className="p-[13px]">{1 + 1} math</div>
`;

const COUNTER = (label: string) => `"use client";
import { useState } from "react";
export function Counter({ start }: { start: number }) {
  const [n, setN] = useState(start);
  return <button id="counter" onClick={() => setN(n + 1)}>${label} {n}</button>;
}
`;

async function writeFiles(root: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
}

const react = { react: "^19", "react-dom": "^19" };
const tsconfig = JSON.stringify({
  compilerOptions: {
    jsx: "preserve",
    module: "esnext",
    moduleResolution: "bundler",
    paths: { "@/*": ["./src/*"] },
  },
});

async function fixture() {
  const ws = await workspace(DIR);
  await exec("git", ["-C", ws.cwd, "init", "-q"]);
  await writeFiles(ws.cwd, {
    ".gitignore": "node_modules\ndist\n",
    "web/index.html": HTML,
    "web/dist/style.css": "h1 { color: rgb(1, 2, 3); }",
    "rooted.css": "#out { color: rgb(7, 8, 9); }",
    "web/js/classic.js": "window.classic = true;",
    "web/js/main.js": `import { greet } from "./dep.js";
document.getElementById("out").textContent = greet();
document.getElementById("data").textContent = (await (await fetch("data.json")).json()).ok;
`,
    "web/js/dep.js": `export const greet = () => "module ran";`,
    "data.json": `{"ok":"root"}`,
    "web/data.json": `{"ok":"fetched"}`,
    "web/img/dot space.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="40" fill="teal"/></svg>`,
    "web/sub/index.html": `<h1>Sub</h1><script>throw new Error("boom from page")</script>`,
    "app.html": `<div id="root"></div><script type="module" src="/src/main.tsx"></script>`,
    "src/main.tsx": "const x: number = 1;",
    "notes.md": "# Plain markdown\n",
    "orphan.mdx": "# no package\n",
    "site/package.json": JSON.stringify({
      name: "site",
      private: true,
      dependencies: {
        ...react,
        tailwindcss: "^4",
        "@tailwindcss/postcss": "^4",
      },
    }),
    "site/tsconfig.json": tsconfig,
    "site/postcss.config.mjs": `export default { plugins: { "@tailwindcss/postcss": {} } };`,
    "site/src/globals.css": `@import "tailwindcss";\n`,
    "site/src/components/counter.tsx": COUNTER("Count"),
    "site/src/components/aliased.tsx": `export const Aliased = ({ children }: any) => <section id="aliased">{children}</section>;`,
    "site/src/mdx-components.tsx": `export function useMDXComponents(c: any) { return { ...c, h1: (p: any) => <h1 data-shared {...p} />, Shared: () => <i id="shared">shared</i> }; }`,
    "site/src/content/page.mdx": MDX,
    "site/src/content/page.css": "#aliased { color: rgb(4, 5, 6); }",
    "site/src/content/nested.mdx": `<div id="nested"><Shared /></div>\n`,
    "site/src/content/broken.mdx": "# Oops\n\n<Unclosed>\n",
    "site/src/content/missing.mdx": "# Needs one\n\n<Callout>hi</Callout>\n",
    "vite-site/package.json": JSON.stringify({
      name: "vite-site",
      private: true,
      type: "module",
      dependencies: react,
      devDependencies: {
        vite: "^7",
        "@vitejs/plugin-react": "^5",
        "@mdx-js/rollup": "^3",
      },
    }),
    "vite-site/vite.config.ts": `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import mdx from "@mdx-js/rollup";
export default defineConfig({ plugins: [{ enforce: "pre", ...mdx() }, react()], define: { __FROM_CONFIG__: JSON.stringify("own config") } });`,
    "vite-site/doc.mdx": `# Vite doc\n\n<p id="cfg">{__FROM_CONFIG__}</p>\n`,
  });
  await Promise.all(
    ["site", "vite-site"].map((dir) =>
      exec("npm", ["install", "--no-audit", "--no-fund", "--prefer-offline"], {
        cwd: join(ws.cwd, dir),
      }),
    ),
  );
  await writeFile(join(DIR, "secret.txt"), "secret");
  await symlink(join(DIR, "secret.txt"), join(ws.cwd, "web/escape.txt"));
  await exec("git", ["-C", ws.cwd, "add", "-A"]);
  await writeProjects(ws);
  return ws;
}

async function clickAt(cdp: Session, finder: string) {
  const hit = await poll(
    () =>
      cdp.evaluate<{ x: number; y: number } | null>(`(() => {
        const el = ${finder};
        const r = el?.getBoundingClientRect();
        return r && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      })()`),
    (v) => v !== null,
  );
  if (!hit) throw new Error(`nothing to click for ${finder}`);
  await cdp.click(Math.round(hit.x), Math.round(hit.y));
  await sleep(400);
}

const visible = `(e) => e.getBoundingClientRect().height > 0`;
const button = (text: string) =>
  `[...document.querySelectorAll("button")].filter(${visible}).find((b) => b.innerText.trim() === ${JSON.stringify(text)})`;

async function openFile(cdp: Session, rel: string) {
  const name = rel.split("/").at(-1)!;
  await clickAt(
    cdp,
    `[...document.querySelectorAll('input[placeholder="Filter files…"]')].find(${visible})`,
  );
  await cdp.evaluate(`document.activeElement.select()`);
  await cdp.type(rel);
  await sleep(700);
  await clickAt(
    cdp,
    `[...document.querySelectorAll("button[title]")].filter(${visible}).find((b) => b.title === ${JSON.stringify(rel)} || b.title.endsWith(${JSON.stringify("/" + name)}))`,
  );
}

const issues = (cdp: Session) =>
  cdp.evaluate<string[]>(
    `[...document.querySelectorAll("[data-preview-issues] li")].filter(${visible}).map((li) => li.textContent)`,
  );

const paneText = (cdp: Session) =>
  cdp.evaluate<string>(`document.body.innerText`);

/** The MDX servers of this run, by the package folder they work in. */
async function mdxServers(): Promise<string[]> {
  const { stdout } = await exec("sh", [
    "-c",
    `for p in $(pgrep -f 'Helper.*node.mojom.NodeService'); do lsof -a -p $p -d cwd -Fn 2>/dev/null | grep '^n'; done; true`,
  ]);
  return stdout
    .split("\n")
    .map((l) => l.slice(1).replace("/private", ""))
    .filter((d) => d.startsWith(`${DIR}/repo`));
}

const mode = (cdp: Session) =>
  cdp.evaluate<string | undefined>(
    `[...document.querySelectorAll("button[aria-pressed=true]")].filter(${visible}).map((b) => b.innerText.trim()).find((t) => t === "Code" || t === "Preview")`,
  );

const preview = (cdp: Session) => clickAt(cdp, button("Preview"));

async function rememberChecks(cdp: Session) {
  console.log("— remembered mode");
  await openFile(cdp, "web/sub/index.html");
  check("HTML opens in Code at first", (await mode(cdp)) === "Code");
  await openFile(cdp, "notes.md");
  await preview(cdp);
  await openFile(cdp, "site/src/content/nested.mdx");
  check("MDX follows Markdown", (await mode(cdp)) === "Preview");
  await openFile(cdp, "app.html");
  check("HTML doesn't", (await mode(cdp)) === "Code");
  await preview(cdp);
  await openFile(cdp, "web/index.html");
  check("the next HTML file opens in Preview", (await mode(cdp)) === "Preview");
  await openFile(cdp, "notes.md");
  await clickAt(cdp, button("Code"));
  await openFile(cdp, "orphan.mdx");
  check("back to Code is remembered too", (await mode(cdp)) === "Code");
  await openFile(cdp, "site/src/content/nested.mdx");
  check("an open tab keeps its own mode", (await mode(cdp)) === "Preview");
  await openFile(cdp, "web/index.html");
  await sleep(500);
  await cdp.send("Page.reload");
  const restored = await poll(
    () => mode(cdp).catch(() => undefined),
    (v) => v === "Preview",
  );
  check(
    "HTML mode survives a restart of the window",
    restored === "Preview",
    restored,
  );
  await cdp.evaluate(
    `localStorage.setItem("fileViewer.previewMarkdown", "true")`,
  );
  await cdp.send("Page.reload");
  await poll(
    () => mode(cdp).catch(() => undefined),
    (v) => v === "Preview",
  );
  await sleep(2500);
  const servers = await mdxServers();
  check("a background MDX tab starts no server", servers.length === 0, servers);
  await cdp.evaluate(
    `localStorage.removeItem("fileViewer.previewMarkdown"); localStorage.removeItem("fileViewer.previewHtml")`,
  );
}

async function htmlChecks(cdp: Session, cwd: string) {
  console.log("— HTML");
  const page = "/web/index.html";
  const read = <T>(expr: string) => inPage<T>(page, expr);
  await openFile(cdp, "web/index.html");
  await preview(cdp);

  const out = await poll(
    () => read<string>(`document.getElementById("data")?.textContent`),
    (v) => v === "fetched",
  );
  check("module script, its import and fetch ran", out === "fetched", out);
  const state = await read<Record<string, unknown>>(`({
    out: document.getElementById("out").textContent,
    classic: window.classic,
    color: getComputedStyle(document.querySelector("h1")).color,
    text: document.querySelector("h1").textContent,
    img: document.getElementById("pic").naturalWidth,
    rooted: getComputedStyle(document.getElementById("out")).color,
    api: typeof window.electronAPI,
    parent: (() => { try { return typeof parent.document; } catch (e) { return e.name; } })(),
  })`);
  check(
    "classic script, CSS, image and UTF-8 load",
    state?.out === "module ran" &&
      state.classic === true &&
      state.color === "rgb(1, 2, 3)" &&
      state.img === 80 &&
      state.text === "Static site — ünïcode",
    state,
  );
  check(
    "/rooted.css resolves from the project root",
    state?.rooted === "rgb(7, 8, 9)",
  );
  check(
    "page can't reach Plan's window or API",
    state?.parent === "SecurityError" && state.api === "undefined",
  );
  const range = await read<unknown>(
    `fetch("js/dep.js", { headers: { Range: "bytes=0-5" } }).then(async (r) => [r.status, await r.text()])`,
  );
  check(
    "range requests work (video seeking)",
    JSON.stringify(range) === '[206,"export"]',
    range,
  );
  const outside = await read<number>(
    `fetch("escape.txt").then((r) => r.status)`,
  );
  check("a symlink out of the project is refused", outside === 403, outside);
  const listed = await poll(
    () => issues(cdp),
    (v) => v.length > 0,
  );
  check(
    "missing file is listed",
    listed.some((i) => i.includes("Not found: web/css/absent.css")),
    listed,
  );
  await shot(cdp, "html");

  await writeFile(
    join(cwd, "web/dist/style.css"),
    "h1 { color: rgb(9, 9, 9); }",
  );
  const recolored = await poll(
    () => read<string>(`getComputedStyle(document.querySelector("h1")).color`),
    (v) => v === "rgb(9, 9, 9)",
  );
  check(
    "editing a git-ignored stylesheet reloads",
    recolored === "rgb(9, 9, 9)",
    recolored,
  );
  await read(`window.kept = true`);
  await writeFile(join(cwd, "src/other.ts"), "export {};");
  await sleep(1500);
  check(
    "an unrelated file change doesn't reload",
    (await read(`window.kept`)) === true,
  );
  await mkdir(join(cwd, "web/css"), { recursive: true });
  await writeFile(
    join(cwd, "web/css/absent.css"),
    "p { color: rgb(3, 3, 3); }",
  );
  const appeared = await poll(
    () =>
      read<string>(`getComputedStyle(document.getElementById("data")).color`),
    (v) => v === "rgb(3, 3, 3)",
  );
  check(
    "a missing file that appears is picked up",
    appeared === "rgb(3, 3, 3)",
    appeared,
  );
  const cleared = await poll(
    () => issues(cdp),
    (v) => !v.some((i) => i.includes("absent")),
  );
  check(
    "and leaves the list",
    !cleared.some((i) => i.includes("absent")),
    cleared,
  );

  await read(`document.getElementById("blank").click()`);
  const sub = await poll(
    () =>
      inPage<string>("/web/sub/", `document.querySelector("h1")?.textContent`),
    (v) => v === "Sub",
  );
  check("a new-window link opens in place", sub === "Sub", sub);
  const boom = await poll(
    () => issues(cdp),
    (v) => v.some((i) => i.includes("boom")),
  );
  check(
    "a script error is listed",
    boom.some((i) => i.includes("boom from page")),
    boom,
  );

  await openFile(cdp, "app.html");
  await preview(cdp);
  const build = await poll(
    () => issues(cdp),
    (v) => v.length > 0,
  );
  check(
    "HTML that needs a build says so",
    build.some((i) => i.includes("src/main.tsx needs a build step")),
    build,
  );
  await shot(cdp, "html-needs-build");
}

async function mdxChecks(cdp: Session, cwd: string) {
  console.log("— MDX");
  const file = (name: string) => encodeURIComponent(`/${name}`);
  const read = <T>(name: string, expr: string) => inPage<T>(file(name), expr);
  const start = Date.now();
  await openFile(cdp, "site/src/content/page.mdx");
  await preview(cdp);
  const counter = await poll(
    () =>
      read<string>(
        "page.mdx",
        `document.getElementById("counter")?.textContent`,
      ),
    (v) => !!v,
  );
  check("imported component renders with props", counter === "Count 2", {
    counter,
    ms: Date.now() - start,
  });
  await read("page.mdx", `document.getElementById("counter").click()`);
  const state = await read<Record<string, unknown>>(
    "page.mdx",
    `({
    n: document.getElementById("counter").textContent,
    aliased: document.querySelector("#aliased strong")?.textContent,
    css: getComputedStyle(document.getElementById("aliased")).color,
    shared: document.querySelectorAll("#shared").length,
    nested: !!document.querySelector("#nested #shared"),
    h1: document.querySelector("h1")?.hasAttribute("data-shared"),
    td: document.querySelectorAll("td").length,
    math: document.getElementById("tw").textContent,
    pad: getComputedStyle(document.getElementById("tw")).padding,
    front: document.body.innerText.includes("title: Hello"),
  })`,
  );
  check("hooks work", state?.n === "Count 3", state?.n);
  check(
    "tsconfig alias and CSS import work",
    state?.aliased === "bold" && state.css === "rgb(4, 5, 6)",
    state,
  );
  check(
    "mdx-components apply, in nested MDX too",
    state?.shared === 2 && state.nested === true && state.h1 === true,
  );
  check(
    "table, expression, frontmatter",
    state?.td === 2 && state.math === "2 math" && state.front === false,
  );
  check(
    "no Tailwind before a stylesheet is chosen",
    state?.pad === "0px",
    state?.pad,
  );
  await shot(cdp, "mdx-no-stylesheet");

  const picked = await cdp.evaluate<string[]>(`(() => {
    const s = [...document.querySelectorAll("select")].filter(${visible}).find((s) => [...s.options].some((o) => o.value === "src/globals.css"));
    if (!s) return [];
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "src/globals.css");
    s.dispatchEvent(new Event("change", { bubbles: true }));
    return [...s.options].map((o) => o.value);
  })()`);
  const pad = await poll(
    () =>
      read<string>(
        "page.mdx",
        `getComputedStyle(document.getElementById("tw")).padding`,
      ),
    (v) => v === "13px",
  );
  check("chosen stylesheet runs Tailwind", pad === "13px", { pad, picked });
  await sleep(500);
  const saved = await readFile(
    join(DIR, "home/.plan/mdx-stylesheets.json"),
    "utf8",
  ).catch(() => "");
  check("the choice is saved", saved.includes("src/globals.css"), saved);
  await shot(cdp, "mdx");

  await writeFile(
    join(cwd, "site/src/components/counter.tsx"),
    COUNTER("Edited"),
  );
  const edited = await poll(
    () =>
      read<string>(
        "page.mdx",
        `document.getElementById("counter")?.textContent`,
      ),
    (v) => v === "Edited 2",
  );
  check("editing a component updates the page", edited === "Edited 2", edited);

  await openFile(cdp, "site/src/content/broken.mdx");
  await preview(cdp);
  const overlay = `document.querySelector("vite-error-overlay")?.shadowRoot.querySelector(".message-body")?.textContent`;
  const syntax = await poll(
    () => read<string>("broken.mdx", overlay),
    (v) => !!v,
  );
  check("a syntax error is shown", !!syntax?.includes("Unclosed"), syntax);
  await shot(cdp, "mdx-syntax-error");
  await writeFile(join(cwd, "site/src/content/broken.mdx"), "# Fixed\n");
  const fixed = await poll(
    () =>
      read<string>("broken.mdx", `document.querySelector("h1")?.textContent`),
    (v) => v === "Fixed",
  );
  check("and recovers once fixed", fixed === "Fixed", fixed);

  await openFile(cdp, "site/src/content/missing.mdx");
  await preview(cdp);
  const missing = await poll(
    () =>
      read<string>(
        "missing.mdx",
        `document.querySelector(".plan-mdx-error")?.textContent`,
      ),
    (v) => !!v,
  );
  check(
    "a component nobody provides is named",
    !!missing?.includes("Callout"),
    missing,
  );
  await shot(cdp, "mdx-missing-component");

  await openFile(cdp, "vite-site/doc.mdx");
  await preview(cdp);
  const own = await poll(
    () =>
      read<string>("doc.mdx", `document.getElementById("cfg")?.textContent`),
    (v) => !!v,
  );
  check("a Vite project uses its own config", own === "own config", own);

  await openFile(cdp, "orphan.mdx");
  await preview(cdp);
  const orphan = await poll(
    () => paneText(cdp),
    (v) => v.includes("No package.json"),
  );
  check("no package.json is explained", orphan.includes("No package.json"));

  const running = await mdxServers();
  check("one server per package", running.length === 2, running);
  const dirty = (
    await exec("git", ["-C", cwd, "status", "--porcelain", "--ignored"])
  ).stdout;
  check("nothing is written into the project", !dirty.includes(".vite"));
}

async function shellChecks(cdp: Session) {
  console.log("— app around it");
  await openFile(cdp, "notes.md");
  await preview(cdp);
  const md = await poll(
    () =>
      cdp.evaluate<string>(
        `[...document.querySelectorAll("h1")].filter(${visible}).map((e) => e.textContent).join()`,
      ),
    (v) => v.includes("Plain markdown"),
  );
  check("markdown preview still works", md.includes("Plain markdown"), md);

  await openFile(cdp, "web/index.html");
  await clickAt(
    cdp,
    `[...document.querySelectorAll("iframe")].find(${visible})`,
  );
  const focused = await cdp.evaluate<string>(`document.activeElement.tagName`);
  await cdp.keyEvent(
    "rawKeyDown",
    { key: "Control", code: "ControlLeft", vk: 17 },
    MOD.ctrl,
  );
  await cdp.keyEvent(
    "rawKeyDown",
    { key: "Tab", code: "Tab", vk: 9 },
    MOD.ctrl,
  );
  await sleep(500);
  await shot(cdp, "switcher-from-preview");
  const before = await cdp.evaluate<string>(SWITCHER);
  await cdp.keyEvent("keyUp", { key: "Control", code: "ControlLeft", vk: 17 });
  await sleep(500);
  const after = await cdp.evaluate<string>(SWITCHER);
  check(
    "Ctrl+Tab works while the page has focus",
    focused === "IFRAME" && before === "open" && after === "closed",
    { focused, before, after },
  );

  await cdp.send("Page.reload");
  const gone = await poll(mdxServers, (v) => v.length === 0);
  check("reloading the window stops every MDX server", gone.length === 0, gone);
}

const SWITCHER = `[...document.querySelectorAll("div")].some((d) => d.children.length === 0 && d.textContent === "Tabs & chats") ? "open" : "closed"`;

async function connectWhenReady(): Promise<Session> {
  for (let i = 0; i < 60; i++) {
    const cdp = await connect(PORT).catch(() => null);
    if (cdp) return cdp;
    await sleep(500);
  }
  throw new Error("no Plan window appeared on CDP");
}

/** Killed outright at the end: a packaged Plan answers SIGTERM with a prompt. */
const startPackaged = (app: string, home: string) =>
  spawn(
    join(app, "Contents/MacOS/Plan"),
    [
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${join(DIR, "user-data")}`,
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ],
    { env: { ...process.env, HOME: home }, stdio: "ignore" },
  );

async function main() {
  await stop(PORT).catch(() => undefined);
  await poll(
    () => isUp(PORT),
    (up) => !up,
  );
  // Its helpers outlive the port by a moment, still writing to user-data.
  await sleep(1000);
  const ws = await fixture();
  const packaged = APP ? startPackaged(APP, ws.home) : null;
  if (!packaged)
    await launch({
      port: PORT,
      repo: REPO,
      mode: "preview",
      build: flag("--build"),
      home: ws.home,
      userDataDir: join(DIR, "user-data"),
    });
  const cdp = await connectWhenReady();
  try {
    await clickAt(
      cdp,
      `[...document.querySelectorAll("body *")].find((e) => e.children.length === 0 && e.textContent.trim() === "repo" && e.getBoundingClientRect().left < 300 && e.getBoundingClientRect().height > 0)`,
    );
    await sleep(1000);
    await cdp.evaluate(`(() => {
      const t = [...document.querySelectorAll("[role=tab]")].find((e) => e.innerText.trim() === "Files");
      for (const type of ["pointerdown", "mousedown"]) t.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
      t.click();
    })()`);
    if (flag("--remember")) await rememberChecks(cdp);
    else {
      await htmlChecks(cdp, ws.cwd);
      await mdxChecks(cdp, ws.cwd);
      await shellChecks(cdp);
    }
  } catch (e) {
    await shot(cdp, "failure");
    throw e;
  } finally {
    cdp.close();
    if (packaged) packaged.kill("SIGKILL");
    else if (!flag("--keep")) await stop(PORT);
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
