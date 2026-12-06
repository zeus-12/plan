#!/usr/bin/env -S npx tsx
/**
 * Scroll cost and stability of a chat whose replies embed images and video.
 *
 *   pnpm -C skills/control-plan exec tsx media-scroll-test.ts
 *     [--mode dev|preview] [--no-media] [--keep] [--json file]
 *
 * Scrolls the same stretch of transcript twice: once at a reader's pace, then
 * a flick back through it. The second pass is the one that is asserted: every
 * row in it has been rendered and measured before, so a row that changes
 * height there is the window being lied to about its size.
 *
 * `--no-media` writes the same transcript with the embeds as plain text: the
 * control that says how much of a number the media is responsible for.
 */

import { execFile } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { coverage } from "./src/checks.ts";
import { CHAT } from "./src/surface.ts";
import {
  body,
  workspace,
  writeProjects,
  type Workspace,
} from "./src/fixture.ts";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9342;
const DIR = "/tmp/plan-media-scroll-fixture";
const SESSION_ID = "00000000-0000-4000-8000-0000000000bb";
const SESSION_NAME = "Media Scroll Chat";
const ROWS = 400;
// Not a divisor of the 480px media cap: a jolt is told from a wheel step by
// its size, and a 480px image arriving would pass for three steps of 160.
const WHEEL_PX = 173;
const WHEEL_STEPS = 100;
/** A reader's pace: media has the window's lead time to load before it shows. */
const VISIT_GAP_MS = 120;
/** A flick back through rows already seen. */
const REVISIT_GAP_MS = 40;

const argv = process.argv.slice(2);
const keep = argv.includes("--keep");
const noMedia = argv.includes("--no-media");
const mode = argv[argv.indexOf("--mode") + 1] === "preview" ? "preview" : "dev";
const jsonArg = argv.indexOf("--json");
const JSON_OUT = jsonArg >= 0 ? argv[jsonArg + 1] : null;
const TRACE = argv.includes("--trace");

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

/** Screenshot-sized stills in the shapes a chat really gets, and short clips. */
const STILLS = [
  { size: "2880x1800", src: "testsrc2" },
  { size: "1440x900", src: "smptebars" },
  { size: "1170x2532", src: "testsrc2" },
  { size: "3024x1964", src: "mandelbrot" },
  { size: "800x600", src: "testsrc" },
  { size: "1920x1080", src: "rgbtestsrc" },
];
const CLIPS = [
  { size: "1920x1080", seconds: 4 },
  { size: "1280x720", seconds: 6 },
];

const ffmpeg = (...args: string[]) =>
  exec("ffmpeg", ["-loglevel", "error", "-y", ...args]);

async function fixture(): Promise<{ ws: Workspace; embeds: number }> {
  const ws = await workspace(DIR);
  const media = join(ws.cwd, "media");
  await mkdir(media, { recursive: true });
  await Promise.all([
    ...STILLS.map((s, k) =>
      ffmpeg(
        "-f",
        "lavfi",
        "-i",
        `${s.src}=size=${s.size}`,
        "-frames:v",
        "1",
        join(media, `still-${k}.png`),
      ),
    ),
    ...CLIPS.map((c, k) =>
      ffmpeg(
        "-f",
        "lavfi",
        "-i",
        `testsrc2=size=${c.size}:rate=30`,
        "-t",
        String(c.seconds),
        "-pix_fmt",
        "yuv420p",
        join(media, `clip-${k}.mp4`),
      ),
    ),
  ]);

  // Every embed gets its own file: a real chat shows a different screenshot
  // each time, and one shared path would let a single decode serve them all.
  let embeds = 0;
  const embed = async (kind: "still" | "clip", n: number) => {
    const pool = kind === "still" ? STILLS.length : CLIPS.length;
    const ext = kind === "still" ? "png" : "mp4";
    const path = join(media, `${kind}-embed-${embeds}.${ext}`);
    await copyFile(join(media, `${kind}-${n % pool}.${ext}`), path);
    embeds++;
    return path;
  };
  const inReply = async (kind: "still" | "clip", n: number) => {
    const path = await embed(kind, n);
    return noMedia ? `(${kind} ${path})` : `![${kind}](${path})`;
  };
  // What Claude Code records for a pasted screenshot.
  const attached = async (n: number) => {
    const path = await embed("still", n);
    return noMedia ? `(attached ${path})` : `[Image: source: ${path}]`;
  };

  const base = { cwd: ws.cwd, sessionId: SESSION_ID, version: "2.1.334" };
  const lines: string[] = [];
  let parent: string | null = null;
  for (let i = 0; i < ROWS; i++) {
    const uuid = `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;
    const user = i % 2 === 0;
    const parts = [body(i, 18 + (i % 11) * 4)];
    if (!user && i % 6 === 1) parts.push(await inReply("still", i));
    if (!user && i % 18 === 7) parts.push(await inReply("still", i + 1));
    if (!user && i % 30 === 3) parts.push(await inReply("clip", i));
    if (parts.length > 1) parts.push(body(i + 3, 14));
    const attachment = user && i % 10 === 4 ? await attached(i) : null;
    lines.push(
      JSON.stringify({
        ...base,
        type: user ? "user" : "assistant",
        uuid,
        parentUuid: parent,
        timestamp: new Date(
          Date.parse("2026-01-01T00:00:00.000Z") + i * 60_000,
        ).toISOString(),
        message: user
          ? { role: "user", content: attachment ?? parts.join("\n\n") }
          : {
              id: `msg_${i}`,
              type: "message",
              role: "assistant",
              model: "claude-opus-5-5",
              content: [{ type: "text", text: parts.join("\n\n") }],
              stop_reason: "end_turn",
              usage: { input_tokens: 1, output_tokens: 1 },
            },
      }),
    );
    parent = uuid;
  }
  await writeFile(
    join(ws.home, ".claude", "projects", ws.encoded, `${SESSION_ID}.jsonl`),
    lines.join("\n") + "\n",
  );
  await writeProjects(ws, { [SESSION_ID]: SESSION_NAME });
  return { ws, embeds };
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

async function clickText(cdp: Session, text: string) {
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
}

// resizes: a row changed height. corrections: script moved scrollTop.
// jolts: the row mid-viewport was painted off a whole number of wheel steps.
const WATCH = `(() => {
  const el = ${CHAT.scroller};
  const w = (window.__ms = {
    frames: [], resizes: 0, resizedPx: 0, resizedRows: new Set(), log: [],
    corrections: 0, correctedPx: 0, jolts: 0, worstJoltPx: 0,
    heights: new WeakMap(), media: { img: 0, video: 0 },
  });
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      const h = e.target.offsetHeight;
      const was = w.heights.get(e.target);
      w.heights.set(e.target, h);
      if (was === undefined || Math.abs(was - h) < 1) continue;
      w.resizes++; w.resizedPx += Math.abs(was - h);
      w.resizedRows.add(e.target.getAttribute("data-msg-row"));
      const media = e.target.querySelector("img,video");
      w.log.push({
        row: +e.target.getAttribute("data-row"), from: was, to: h,
        media: media ? media.tagName + (media.complete ?? media.readyState) : e.target.children.length ? "none" : "empty",
        top: Math.round(e.target.getBoundingClientRect().top - el.getBoundingClientRect().top),
      });
    }
  });
  const watchRows = () => {
    for (const row of el.querySelectorAll("${CHAT.row}")) {
      if (w.heights.has(row)) continue;
      w.heights.set(row, row.offsetHeight);
      ro.observe(row);
    }
  };
  watchRows();
  const mo = new MutationObserver(watchRows);
  mo.observe(el, { childList: true, subtree: true });

  const desc = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) {
      const before = desc.get.call(this);
      desc.set.call(this, v);
      const moved = Math.abs(desc.get.call(this) - before);
      if (moved > 1.5) { w.corrections++; w.correctedPx += moved; }
    },
  });

  const paneTop = el.getBoundingClientRect().top;
  const mid = paneTop + el.clientHeight / 2;
  let held = null, heldTop = 0, last = 0;
  // Sampled from a resize observer that fires every frame, after the app's
  // own: that is the layout the frame paints. Read any earlier and a height
  // change the app absorbs before paint looks like one the reader saw.
  const beat = document.body.appendChild(document.createElement("div"));
  beat.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden";
  const painted = new ResizeObserver(() => {
    if (held && held.isConnected) {
      const moved = held.getBoundingClientRect().top - heldTop;
      const off = Math.abs(moved) % ${WHEEL_PX};
      const err = Math.min(off, ${WHEEL_PX} - off);
      if (err > 2) { w.jolts++; w.worstJoltPx = Math.max(w.worstJoltPx, err); }
    }
    held = document.elementFromPoint(el.getBoundingClientRect().left + 40, mid)
      ?.closest("${CHAT.row}") ?? null;
    heldTop = held ? held.getBoundingClientRect().top : 0;
  });
  painted.observe(beat);
  const tick = (t) => {
    if (last) w.frames.push(t - last);
    last = t;
    beat.style.height = beat.style.height === "1px" ? "2px" : "1px";
    w.raf = requestAnimationFrame(tick);
  };
  w.raf = requestAnimationFrame(tick);
  w.stop = () => {
    cancelAnimationFrame(w.raf); ro.disconnect(); mo.disconnect();
    painted.disconnect(); beat.remove();
    delete el.scrollTop;
  };
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`;

const REPORT = `(() => {
  const w = window.__ms;
  w.stop();
  const f = [...w.frames].sort((a, b) => a - b);
  const el = ${CHAT.scroller};
  return {
    frames: f.length,
    p50Ms: +f[Math.floor(f.length * 0.5)].toFixed(1),
    p95Ms: +f[Math.floor(f.length * 0.95)].toFixed(1),
    worstMs: Math.round(f[f.length - 1]),
    over33Ms: f.filter((d) => d > 33).length,
    over50Ms: f.filter((d) => d > 50).length,
    resizes: w.resizes,
    resizedRows: w.resizedRows.size,
    resizedPx: Math.round(w.resizedPx),
    resized: w.log.filter((l) => l.media !== "none" && l.media !== "empty").slice(0, 40),
    corrections: w.corrections,
    correctedPx: Math.round(w.correctedPx),
    jolts: w.jolts,
    worstJoltPx: Math.round(w.worstJoltPx),
    imgs: el.querySelectorAll("img").length,
    videos: el.querySelectorAll("video").length,
  };
})()`;

interface Pass {
  frames: number;
  p50Ms: number;
  p95Ms: number;
  worstMs: number;
  over33Ms: number;
  over50Ms: number;
  resizes: number;
  resizedRows: number;
  resizedPx: number;
  /** The first few, for a failure to point at: row, heights, what it held. */
  resized: {
    row: number;
    from: number;
    to: number;
    media: string;
    top: number;
  }[];
  corrections: number;
  correctedPx: number;
  jolts: number;
  worstJoltPx: number;
  imgs: number;
  videos: number;
}

/** Up `WHEEL_STEPS` wheel notches and back down, watched. */
async function scrollPass(cdp: Session, gapMs: number): Promise<Pass> {
  const at = await cdp.evaluate<{ x: number; y: number }>(WATCH);
  await sleep(200);
  for (const delta of [-WHEEL_PX, WHEEL_PX]) {
    for (let i = 0; i < WHEEL_STEPS; i++) {
      await cdp.wheel(at.x, at.y, delta);
      await sleep(gapMs);
    }
    await sleep(600);
  }
  return cdp.evaluate<Pass>(REPORT);
}

/** Where the time of whatever `run` does went, by trace event, in ms. */
async function traced<T>(
  cdp: Session,
  run: () => Promise<T>,
): Promise<{ result: T; totalsMs: { name: string; ms: number }[] }> {
  const events: any[] = [];
  cdp.on("Tracing.dataCollected", (p) => events.push(...(p.value ?? [])));
  let done!: () => void;
  const complete = new Promise<void>((r) => (done = r));
  cdp.on("Tracing.tracingComplete", () => done());
  await cdp.send("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: {
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "blink",
        "cc",
        "media",
      ],
    },
  });
  const result = await run();
  await cdp.send("Tracing.end");
  await complete;
  const totals = new Map<string, number>();
  for (const e of events) {
    if (e.ph !== "X" || typeof e.dur !== "number") continue;
    totals.set(e.name, (totals.get(e.name) ?? 0) + e.dur / 1000);
  }
  return {
    result,
    totalsMs: [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([name, ms]) => ({ name, ms: Math.round(ms) })),
  };
}

async function main() {
  const { ws, embeds } = await fixture();
  await stop(PORT).catch(() => undefined);
  await sweep();
  console.log(
    `launching (${mode}, ${noMedia ? "no media" : `${embeds} embeds`})…`,
  );
  await launch({
    port: PORT,
    repo: REPO,
    mode,
    home: ws.home,
    userDataDir: join(DIR, "user-data"),
  });
  const cdp = await connectWhenReady();
  try {
    const guard = await cdp.guard();
    const ready = await waitFor<boolean>(
      cdp,
      `[...document.querySelectorAll("button,[role=button]")].some((e) =>
         (e.innerText || "").includes(${JSON.stringify(SESSION_NAME)}))`,
      60_000,
    );
    if (!ready) throw new Error("fixture never rendered");
    await clickText(cdp, SESSION_NAME);
    const open = await waitFor<boolean>(
      cdp,
      `(() => { const el = ${CHAT.scroller};
        return !!el && el.querySelectorAll("${CHAT.row}").length > 20 &&
          el.scrollHeight - el.scrollTop - el.clientHeight < 4; })()`,
    );
    if (!open) throw new Error("chat never opened at its end");
    await sleep(2500);

    const first = await scrollPass(cdp, VISIT_GAP_MS);
    await sleep(1500);
    const run = TRACE
      ? await traced(cdp, () => scrollPass(cdp, REVISIT_GAP_MS))
      : { result: await scrollPass(cdp, REVISIT_GAP_MS), totalsMs: null };
    const second = run.result;
    if (run.totalsMs) console.log("trace       ", JSON.stringify(run.totalsMs));
    const cover = await coverage(cdp, CHAT);

    console.log(`build: ${guard.build}`);
    const brief = (p: Pass) => JSON.stringify({ ...p, resized: undefined });
    console.log("first pass  ", brief(first));
    if (argv.includes("--verbose"))
      console.log(first.resized.map((r) => JSON.stringify(r)).join("\n"));
    console.log("second pass ", brief(second));
    if (JSON_OUT) {
      await mkdir(dirname(JSON_OUT), { recursive: true });
      await writeFile(
        JSON_OUT,
        JSON.stringify(
          { build: guard.build, noMedia, embeds, first, second },
          null,
          2,
        ),
      );
    }

    check("viewport rows have content", cover.PASS === true, cover);
    if (!noMedia)
      check(
        "the stretch scrolled holds media",
        second.imgs + second.videos > 0,
        {
          imgs: second.imgs,
          videos: second.videos,
        },
      );
    check(
      "media loading above the reader never moves what they are reading",
      first.jolts === 0,
      { jolts: first.jolts, worstPx: first.worstJoltPx },
    );
    check(
      "rows seen before keep their height when scrolled back to",
      second.resizes === 0,
      {
        resizes: second.resizes,
        rows: second.resizedRows,
        px: second.resizedPx,
        first: second.resized,
      },
    );
    check(
      "nothing has to move the page under the reader on a revisit",
      second.corrections === 0,
      { corrections: second.corrections, px: second.correctedPx },
    );
    check("the row being read never jolts on a revisit", second.jolts === 0, {
      jolts: second.jolts,
      worstPx: second.worstJoltPx,
    });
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
