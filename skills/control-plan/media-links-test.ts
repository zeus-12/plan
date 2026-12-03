#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for media and file links in Claude's replies in the chat
 * transcript view.
 *
 *   pnpm -C skills/control-plan exec tsx media-links-test.ts [--shots dir] [--keep]
 *
 * Builds its own HOME, so it never touches real chats.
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
const PORT = 9338;
const DIR = "/tmp/plan-media-fixture";
const SESSION_ID = "00000000-0000-4000-8000-0000000000aa";
const SESSION_NAME = "Media Links Chat";
const keep = process.argv.includes("--keep");
const shotsArg = process.argv.indexOf("--shots");
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null;

const sweep = () =>
  new Promise<void>((r) => {
    execFile("pkill", ["-f", `remote-debugging-port=${PORT}`], () => r());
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

async function closeActiveTab(cdp: Session) {
  await cdp.key("w", { meta: true });
  await sleep(500);
}

/** Centre of the first on-screen occurrence of `text` inside `root`. */
const textPoint = (cdp: Session, root: string, text: string, offset = 3) =>
  cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const want = ${JSON.stringify(text)};
    for (const r of document.querySelectorAll(${JSON.stringify(root)})) {
      if (r.getBoundingClientRect().height === 0) continue;
      const walk = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.textContent.indexOf(want);
        if (i < 0) continue;
        n.parentElement.scrollIntoView({ block: "center" });
        const range = document.createRange();
        range.setStart(n, i + ${offset}); range.setEnd(n, i + ${offset} + 1);
        const b = range.getBoundingClientRect();
        if (b.height === 0) continue;
        return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
      }
    }
    return null;
  })()`);

async function hoverThenClick(
  cdp: Session,
  at: { x: number; y: number },
  hoverShot: string,
) {
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: at.x,
    y: at.y,
  });
  await sleep(800);
  await shot(cdp, hoverShot);
  await cdp.click(at.x, at.y);
  await sleep(1500);
}

async function fixture() {
  const ws = await workspace(DIR);
  const src = join(ws.cwd, "src");
  await mkdir(src, { recursive: true });
  await writeFile(
    join(src, "file.ts"),
    Array.from(
      { length: 80 },
      (_, k) => `export const line${k + 1} = ${k + 1};`,
    ).join("\n") + "\n",
  );
  await exec("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=480x270:rate=15",
    "-t",
    "2",
    "-pix_fmt",
    "yuv420p",
    join(ws.cwd, "clip.mp4"),
  ]);
  await exec("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=480x270",
    "-frames:v",
    "1",
    join(ws.cwd, "shot.png"),
  ]);
  await exec("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "smptebars=size=640x360",
    "-frames:v",
    "1",
    join(ws.cwd, "shot2.png"),
  ]);
  await exec("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=1",
    join(ws.cwd, "tone.mp3"),
  ]);

  const text = [
    "Media check:",
    "",
    `![x](${ws.cwd}/shot.png)`,
    "",
    `![x](${ws.cwd}/shot2.png)`,
    "",
    `![x](${ws.cwd}/clip.mp4)`,
    "",
    `![x](${ws.cwd}/tone.mp3)`,
    "",
    `See [file.ts:42](${ws.cwd}/src/file.ts:42) for the line.`,
    "",
    `Bare path: ${ws.cwd}/src/file.ts:10 here.`,
    "",
    `![gone](${ws.cwd}/missing.png) and [gone.ts](${ws.cwd}/gone.ts) stay as written.`,
  ].join("\n");
  const base = { cwd: ws.cwd, sessionId: SESSION_ID, version: "2.1.334" };
  const rows = [
    {
      ...base,
      type: "user",
      uuid: "00000000-0000-4000-9000-0000000000a1",
      parentUuid: null,
      timestamp: "2026-12-01T00:00:00.000Z",
      message: { role: "user", content: "show media" },
    },
    {
      ...base,
      type: "assistant",
      uuid: "00000000-0000-4000-9000-0000000000a2",
      parentUuid: "00000000-0000-4000-9000-0000000000a1",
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

async function transcriptView(cdp: Session) {
  console.log("— transcript view");
  await sidebarTab(cdp, "Chat");
  await clickText(cdp, SESSION_NAME, 2500);
  const media = await waitFor<{
    img: number;
    video: number;
    audio: number;
  }>(
    cdp,
    `(() => {
      const root = [...document.querySelectorAll(".chat-transcript")]
        .find((r) => r.getBoundingClientRect().height > 0);
      if (!root || !root.innerText.includes("Media check")) return null;
      const loaded = (sel, ok) => [...root.querySelectorAll(sel)].filter(ok).length;
      return {
        img: loaded("img", (e) => !e.closest("button") && e.complete && e.naturalWidth > 0),
        video: loaded("video", (e) => e.readyState >= 1 && e.videoWidth > 0),
        audio: loaded("audio", (e) => e.readyState >= 1 && e.duration > 0),
      };
    })()`,
  );
  await sleep(1000);
  await shot(cdp, "transcript-bottom");
  await cdp.evaluate(`[...document.querySelectorAll(".chat-transcript")]
    .forEach((r) => { r.scrollTop = 0; })`);
  await sleep(600);
  await shot(cdp, "transcript-top");
  check("transcript shows the reply", media != null);
  check("both pngs render as loaded <img>s", (media?.img ?? 0) === 2, media);
  check("mp4 renders as a playable <video>", (media?.video ?? 0) === 1, media);
  check("mp3 renders as a playable <audio>", (media?.audio ?? 0) === 1, media);

  await imageGallery(cdp);

  const link = await textPoint(cdp, ".chat-transcript", "file.ts:42");
  check("file link is on screen", link != null);
  if (link) {
    await hoverThenClick(cdp, link, "transcript-link-hover");
    const at = await waitFor<{ tab: string; line: number }>(
      cdp,
      `(${fileCaretSrc})()`,
      5000,
    );
    await shot(cdp, "transcript-link-click");
    check(
      "[file.ts:42](path) opens file.ts at line 42",
      at?.tab.includes("file.ts") === true && at.line === 42,
      at,
    );
    if (at) await closeActiveTab(cdp);
  }
}

const lightboxState = (cdp: Session) =>
  cdp.evaluate<{ file: string; counter: string } | null>(`(() => {
    const img = document.querySelector("body > div.fixed img[alt=preview]");
    if (!img) return null;
    const counter = [...img.parentElement.querySelectorAll("div")]
      .map((d) => d.innerText.trim()).find((t) => / \\/ /.test(t)) ?? "";
    return { file: decodeURIComponent(img.src).split("/").pop(), counter };
  })()`);

async function clickLightboxButton(cdp: Session, label: string) {
  const at = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const b = document.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)});
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (!at) throw new Error(`no lightbox button ${label}`);
  await cdp.click(at.x, at.y);
  await sleep(400);
}

async function imageGallery(cdp: Session) {
  console.log("— embedded image gallery");
  const first = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const root = [...document.querySelectorAll(".chat-transcript")]
      .find((r) => r.getBoundingClientRect().height > 0);
    const img = [...root.querySelectorAll("img")]
      .find((i) => decodeURIComponent(i.src).endsWith("/shot.png"));
    if (!img) return null;
    img.scrollIntoView({ block: "center" });
    const r = img.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  check("first embedded image is on screen", first != null);
  if (!first) return;
  await sleep(300);
  await cdp.click(first.x, first.y);
  await sleep(500);
  await shot(cdp, "gallery-open");
  let s = await lightboxState(cdp);
  check(
    "clicking an embedded image opens it in the lightbox",
    s?.file === "shot.png" && s.counter === "1 / 2",
    s,
  );
  await cdp.key("ArrowRight");
  await sleep(400);
  s = await lightboxState(cdp);
  await shot(cdp, "gallery-arrow-right");
  check(
    "→ steps to the next embedded image",
    s?.file === "shot2.png" && s.counter === "2 / 2",
    s,
  );
  await cdp.key("ArrowLeft");
  await sleep(400);
  s = await lightboxState(cdp);
  check("← steps back", s?.file === "shot.png" && s.counter === "1 / 2", s);
  await clickLightboxButton(cdp, "Next image");
  s = await lightboxState(cdp);
  check("right-edge button steps forward", s?.file === "shot2.png", s);
  await clickLightboxButton(cdp, "Previous image");
  s = await lightboxState(cdp);
  check("left-edge button steps back", s?.file === "shot.png", s);
  await cdp.key("Escape");
  await sleep(400);
  check("Escape closes the lightbox", (await lightboxState(cdp)) == null);
}

const fileCaretSrc = `() => {
  const tab = [...document.querySelectorAll("[role=tab][aria-selected=true]")]
    .map((t) => (t.innerText || "").trim()).find((t) => t.includes(".ts"));
  const ta = [...document.querySelectorAll(".content-card textarea")]
    .find((t) => t.getBoundingClientRect().height > 0);
  if (!tab || !ta) return null;
  return { tab, line: ta.value.slice(0, ta.selectionStart).split("\\n").length };
}`;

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
    await transcriptView(cdp);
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
