#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for the "Open in…" control: which apps it offers for a file,
 * and which one its primary button opens.
 *
 *   pnpm -C skills/control-plan exec tsx open-in-test.ts [--shots dir] [--keep]
 *
 * Builds its own HOME, so it never touches real chats. Needs Preview and
 * QuickTime Player, which ship with macOS.
 */

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { workspace, writeProjects } from "./src/fixture.ts";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9343;
const DIR = "/tmp/plan-open-in-fixture";
const OUTSIDE = "/tmp/plan-open-in-outside";
const SESSION_ID = "00000000-0000-4000-8000-0000000000bb";
const SESSION_NAME = "Open In Chat";
const keep = process.argv.includes("--keep");
const shotsArg = process.argv.indexOf("--shots");
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null;

const sweep = () =>
  new Promise<void>((r) => {
    execFile("pkill", ["-f", `remote-debugging-port=${PORT}`], () => r());
  });

const previewRunning = () =>
  new Promise<boolean>((r) => {
    execFile("pgrep", ["-x", "Preview"], (err) => r(!err));
  });

let failures = 0;
function check(name: string, pass: boolean, detail: unknown = "") {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`,
  );
}

async function shot(cdp: Session, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  const res = await cdp.send("Page.captureScreenshot", { format: "png" });
  const path = join(SHOTS, `${name}.png`);
  await writeFile(path, Buffer.from(res.result.data, "base64"));
  console.log(`      screenshot ${path}`);
}

async function connectWhenReady(): Promise<Session> {
  for (let i = 0; i < 60; i++) {
    const cdp = await connect(PORT).catch(() => null);
    if (cdp) return cdp;
    await sleep(1000);
  }
  throw new Error("no Plan window appeared on CDP");
}

async function waitFor<T>(
  cdp: Session,
  expr: string,
  ms = 20_000,
): Promise<T | null> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = await cdp.evaluate<T>(expr);
    if (v) return v;
    await sleep(300);
  }
  return null;
}

async function clickText(cdp: Session, text: string, settleMs = 700) {
  const hit = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const want = ${JSON.stringify(text.toLowerCase())};
    return [...document.querySelectorAll("button,[role=button],[role=tab]")]
      .map((e) => { const r = e.getBoundingClientRect();
        return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2),
                 w: r.width, h: r.height, text: (e.innerText||"").trim() }; })
      .filter((e) => e.w > 8 && e.h > 8 && e.text.toLowerCase().includes(want))[0] ?? null;
  })()`);
  if (!hit) throw new Error(`no control matching ${JSON.stringify(text)}`);
  await cdp.click(hit.x, hit.y);
  await sleep(settleMs);
}

async function sidebarTab(cdp: Session, name: string) {
  const ok = await cdp.evaluate<boolean>(`(() => {
    const t = [...document.querySelectorAll("[role=tab]")]
      .find((e) => (e.innerText || "").trim() === ${JSON.stringify(name)});
    if (!t) return false;
    t.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    t.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    t.click();
    return true;
  })()`);
  if (!ok) throw new Error(`no sidebar tab ${name}`);
  await sleep(800);
}

/** The visible split button whose primary half is titled `Open <subject> in <app>`. */
const splitButtonSrc = (subject: string) => `(() => {
  const prefix = ${JSON.stringify(`Open ${subject} in `)};
  const primary = [...document.querySelectorAll("button[title]")].find((b) =>
    b.title.startsWith(prefix) && b.getBoundingClientRect().height > 0);
  if (!primary) return null;
  primary.scrollIntoView({ block: "center" });
  const centre = (e) => { const r = e.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
  return {
    defaultApp: primary.title.slice(prefix.length),
    primary: centre(primary),
    chevron: centre(primary.nextElementSibling),
  };
})()`;

interface SplitButton {
  defaultApp: string;
  primary: { x: number; y: number };
  chevron: { x: number; y: number };
}

const MENU_ROWS = `(() => {
  const menu = document.querySelector("body > div.fixed.z-50");
  if (!menu || menu.style.visibility === "hidden") return null;
  return [...menu.querySelectorAll("button span.flex-1")].map((s) => s.innerText.trim());
})()`;

/** The primary button's app and the menu's rows once both have stopped changing. */
async function offered(cdp: Session, subject: string, shotName: string) {
  let last = "";
  let seen: { defaultApp: string; rows: string[] } | null = null;
  for (let i = 0; i < 12; i++) {
    const button = await waitFor<SplitButton>(cdp, splitButtonSrc(subject));
    if (!button) return null;
    await sleep(200);
    const at = await cdp.evaluate<SplitButton>(splitButtonSrc(subject));
    await cdp.click(at.chevron.x, at.chevron.y);
    const rows = await waitFor<string[]>(cdp, MENU_ROWS, 3000);
    const state = JSON.stringify({ defaultApp: at.defaultApp, rows });
    if (rows && state === last) {
      seen = { defaultApp: at.defaultApp, rows };
      await shot(cdp, shotName);
    }
    await cdp.key("Escape");
    await sleep(300);
    if (seen) return seen;
    last = state;
    await sleep(500);
  }
  return null;
}

async function clickPrimary(cdp: Session, subject: string) {
  const at = await cdp.evaluate<SplitButton | null>(splitButtonSrc(subject));
  if (!at) throw new Error(`no Open button for ${subject}`);
  await sleep(200);
  const settled = await cdp.evaluate<SplitButton>(splitButtonSrc(subject));
  await cdp.click(settled.primary.x, settled.primary.y);
  await sleep(1200);
}

const selectedTab = (cdp: Session, name: string) =>
  waitFor<boolean>(
    cdp,
    `[...document.querySelectorAll("[role=tab][aria-selected=true]")]
       .some((t) => (t.innerText || "").includes(${JSON.stringify(name)}))`,
    5000,
  );

const FILE_CARET = `(() => {
  const ta = [...document.querySelectorAll(".content-card textarea")]
    .find((t) => t.getBoundingClientRect().height > 0);
  return ta ? ta.value.slice(0, ta.selectionStart).split("\\n").length : null;
})()`;

const still = (out: string) => ["-frames:v", "1", out];

async function fixture() {
  const ws = await workspace(DIR);
  const src = join(ws.cwd, "src");
  await mkdir(src, { recursive: true });
  await mkdir(OUTSIDE, { recursive: true });
  const source =
    Array.from(
      { length: 80 },
      (_, k) => `export const line${k + 1} = ${k + 1};`,
    ).join("\n") + "\n";
  await writeFile(join(src, "file.ts"), source);
  await writeFile(join(ws.cwd, "notes.md"), "# Notes\n");
  await writeFile(join(OUTSIDE, "outside.ts"), source);
  for (const out of [join(ws.cwd, "shot.png"), join(OUTSIDE, "outside.png")]) {
    await exec("ffmpeg", [
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=480x270",
      ...still(out),
    ]);
  }

  const text = [
    "Open-in check:",
    "",
    `Project source [file.ts:42](${ws.cwd}/src/file.ts:42).`,
    "",
    `Project doc [notes.md](${ws.cwd}/notes.md).`,
    "",
    `Outside source [outside.ts](${OUTSIDE}/outside.ts).`,
    "",
    `![x](${ws.cwd}/shot.png)`,
    "",
    `![x](${OUTSIDE}/outside.png)`,
  ].join("\n");
  const base = { cwd: ws.cwd, sessionId: SESSION_ID, version: "2.1.334" };
  const rows = [
    {
      ...base,
      type: "user",
      uuid: "00000000-0000-4000-9000-0000000000b1",
      parentUuid: null,
      timestamp: "2026-12-01T00:00:00.000Z",
      message: { role: "user", content: "show files" },
    },
    {
      ...base,
      type: "assistant",
      uuid: "00000000-0000-4000-9000-0000000000b2",
      parentUuid: "00000000-0000-4000-9000-0000000000b1",
      timestamp: "2026-12-01T00:00:05.000Z",
      message: {
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
  ];
  await writeFile(
    join(ws.home, ".claude", "projects", ws.encoded, `${SESSION_ID}.jsonl`),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  await writeProjects(ws, { [SESSION_ID]: SESSION_NAME });
  return ws;
}

const VIEWERS = ["Preview", "QuickTime Player"];
const has = (rows: string[] | undefined, label: string) =>
  rows?.includes(label) === true;
const noViewers = (rows: string[] | undefined) =>
  rows != null && VIEWERS.every((v) => !rows.includes(v));

async function openChat(cdp: Session) {
  await sidebarTab(cdp, "Chat");
  await clickText(cdp, SESSION_NAME, 2500);
  const shown = await waitFor<boolean>(
    cdp,
    `[...document.querySelectorAll(".chat-transcript")].some((r) =>
       r.getBoundingClientRect().height > 0 && r.innerText.includes("Open-in check"))`,
  );
  if (!shown) throw new Error("transcript never rendered");
}

const THIRD_PARTY: Record<string, string> = {
  cursor: "com.todesktop.230313mzl4w4u92",
  zed: "dev.zed.Zed",
  xcode: "com.apple.dt.Xcode",
  ghostty: "com.mitchellh.ghostty",
};

const LAUNCH_SERVICES_KNOWS = `
ObjC.import("AppKit");
function run(ids) {
  return JSON.stringify(ids.filter((id) =>
    !$.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(id).isNil()));
}`;

async function installedAppsHaveIcons(cdp: Session) {
  console.log("— installed apps are listed with their icon");
  const { stdout } = await exec("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    LAUNCH_SERVICES_KNOWS,
    ...Object.values(THIRD_PARTY),
  ]);
  const known = JSON.parse(stdout) as string[];
  const installed = Object.keys(THIRD_PARTY).filter((id) =>
    known.includes(THIRD_PARTY[id]),
  );
  const listed = await cdp.evaluate<{ id: string; icon: string | null }[]>(
    `window.electronAPI.listExternalApps()`,
  );
  const drawn = await cdp.evaluate<string[]>(`Promise.all(${JSON.stringify(
    listed.filter((a) => a.icon),
  )}.map((a) => new Promise((done) => {
    const img = new Image();
    img.onload = () => done(img.naturalWidth > 0 ? a.id : null);
    img.onerror = () => done(null);
    img.src = a.icon;
  }))).then((ids) => ids.filter(Boolean))`);
  const missing = installed.filter((id) => !drawn.includes(id));
  check(
    "every installed third-party app is listed with an icon that loads",
    missing.length === 0,
    { installed, missing },
  );
}

async function mainProcessAnswers(cdp: Session, ws: { cwd: string }) {
  console.log("— what main says each file opens in");
  const viewers = (path: string) =>
    cdp.evaluate<string[]>(
      `window.electronAPI.viewersForPath(${JSON.stringify(path)})`,
    );
  const png = await viewers(join(OUTSIDE, "outside.png"));
  check("a png is opened by Preview", png.includes("preview"), png);
  const md = await viewers(join(ws.cwd, "notes.md"));
  check("a markdown file has no viewer", md.length === 0, md);
  const ts = await viewers(join(OUTSIDE, "outside.ts"));
  check("a .ts file has no viewer", ts.length === 0, ts);

  const before = await previewRunning();
  const refused = await cdp.evaluate<{ ok: boolean; error?: string }>(
    `window.electronAPI.openPathInExternalApp("preview", ${JSON.stringify(
      join(ws.cwd, "notes.md"),
    )})`,
  );
  await sleep(1500);
  check(
    "main refuses to launch Preview on a file it can't open",
    refused.ok === false && refused.error === "Preview can't open this file.",
    refused,
  );
  check("refusing did not launch Preview", (await previewRunning()) === before);
}

/** The inline button against the prose it follows: offsets below it, and height it adds to the line, in px. */
const INLINE_BUTTON_FIT = `(() => {
  const link = [...document.querySelectorAll(".chat-transcript a")].find((a) =>
    a.innerText.trim() === "file.ts:42" && a.getBoundingClientRect().height > 0);
  const label = [...(link?.parentElement.querySelectorAll("button span") ?? [])]
    .find((s) => s.innerText.trim() === "Open");
  if (!label) return null;
  const probe = (parent, height, verticalAlign) => {
    const el = document.createElement("span");
    el.style.cssText =
      "display:inline-block;width:0;height:" + height + ";vertical-align:" + verticalAlign;
    parent.append(el);
    const r = el.getBoundingClientRect();
    el.remove();
    return r;
  };
  const baseline = probe(link, "0", "baseline").bottom;
  const xHeight = probe(link, "1ex", "baseline").height;
  const line = link.parentElement;
  const box = label.closest("button").parentElement.getBoundingClientRect();
  return {
    label: probe(label, "0", "baseline").bottom - baseline,
    centre: (box.top + box.bottom) / 2 - (baseline - xHeight / 2),
    added: line.getBoundingClientRect().height - parseFloat(getComputedStyle(line).lineHeight),
  };
})()`;

async function inlineButtonAlignment(cdp: Session) {
  console.log("— the button beside a link lines up with the sentence");
  const fit = await waitFor<{ label: number; centre: number; added: number }>(
    cdp,
    INLINE_BUTTON_FIT,
  );
  await shot(cdp, "inline-button-alignment");
  check(
    "its label shares the sentence's baseline, its box is centred on the text",
    fit != null && Math.abs(fit.label) <= 1 && Math.abs(fit.centre) <= 1,
    fit,
  );
  check(
    "it adds no space above or below the line",
    fit != null && Math.abs(fit.added) < 0.5,
    fit,
  );
}

async function transcriptMenus(cdp: Session) {
  console.log("— transcript menus");
  const source = await offered(cdp, "file.ts", "project-source-menu");
  check(
    "project .ts: Plan is listed first and is the primary button",
    source?.rows[0] === "Plan" && source.defaultApp === "Plan",
    source,
  );
  check("project .ts: no viewer is offered", noViewers(source?.rows), source);

  const doc = await offered(cdp, "notes.md", "project-doc-menu");
  check(
    "project .md: Plan is primary, no viewer is offered",
    doc?.defaultApp === "Plan" && noViewers(doc.rows),
    doc,
  );

  const outside = await offered(cdp, "outside.ts", "outside-source-menu");
  check(
    "outside .ts: neither Plan nor a viewer is offered",
    outside != null && !has(outside.rows, "Plan") && noViewers(outside.rows),
    outside,
  );

  const image = await offered(cdp, "shot.png", "project-image-menu");
  check(
    "project .png: Plan is primary, Preview is still offered",
    image?.defaultApp === "Plan" && has(image.rows, "Preview"),
    image,
  );

  const outsideImage = await offered(cdp, "outside.png", "outside-image-menu");
  check(
    "outside .png: no Plan row, Preview is the primary button",
    outsideImage != null &&
      !has(outsideImage.rows, "Plan") &&
      outsideImage.defaultApp === "Preview",
    outsideImage,
  );
}

async function opensInPlan(cdp: Session) {
  console.log("— the Plan button opens a tab");
  await clickPrimary(cdp, "file.ts");
  const tab = await selectedTab(cdp, "file.ts");
  const line = await waitFor<number>(cdp, FILE_CARET, 5000);
  await shot(cdp, "plan-opens-source");
  check("file.ts opens in a Plan tab at line 42", tab === true && line === 42, {
    tab,
    line,
  });

  const header = await offered(cdp, "this file", "header-source-menu");
  check(
    "header on a .ts tab offers no viewer",
    noViewers(header?.rows),
    header,
  );

  await openChat(cdp);
  await clickPrimary(cdp, "shot.png");
  const imageTab = await selectedTab(cdp, "shot.png");
  await shot(cdp, "plan-opens-image");
  check("shot.png opens in a Plan tab", imageTab === true);

  const imageHeader = await offered(cdp, "this file", "header-image-menu");
  check(
    "header on a .png tab offers Preview",
    has(imageHeader?.rows, "Preview"),
    imageHeader,
  );
}

async function main() {
  const ws = await fixture();
  await stop(PORT).catch(() => undefined);
  await sweep();
  console.log("launching…");
  await launch({
    port: PORT,
    repo: REPO,
    mode: "preview",
    build: !process.argv.includes("--no-build"),
    home: ws.home,
    userDataDir: join(DIR, "user-data"),
  });
  const cdp = await connectWhenReady();
  try {
    if ((await cdp.guard()).build !== "preview")
      throw new Error("not the built renderer");
    const ready = await waitFor<boolean>(
      cdp,
      `[...document.querySelectorAll("button,[role=button]")].some((e) =>
         (e.innerText || "").includes(${JSON.stringify(SESSION_NAME)}))`,
      45_000,
    );
    if (!ready) throw new Error("fixture never rendered");
    await installedAppsHaveIcons(cdp);
    await mainProcessAnswers(cdp, ws);
    await openChat(cdp);
    await inlineButtonAlignment(cdp);
    await transcriptMenus(cdp);
    await opensInPlan(cdp);
  } finally {
    cdp.close();
    if (!keep) {
      await stop(PORT).catch(() => undefined);
      await sweep();
    }
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  if (!keep) {
    await stop(PORT).catch(() => undefined);
    await sweep();
  }
  process.exit(1);
});
