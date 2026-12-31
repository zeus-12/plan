#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for a wrapped split diff: the two halves of every row must sit
 * level, however differently they wrap.
 *
 *   pnpm -C skills/control-plan exec tsx diff-align-test.ts [--keep] [--shots <dir>]
 *
 * Builds its own HOME, so it never touches real repos or comments.
 */

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, sleep, MOD, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { applyConfig } from "./src/settings.ts";
import { workspace, writeProjects } from "./src/fixture.ts";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9352;
const DIR = "/tmp/plan-diff-align-fixture";
const FILE = "post.md";
const keep = process.argv.includes("--keep");
const shotsAt = process.argv.indexOf("--shots");
const shotsDir = shotsAt > 0 ? process.argv[shotsAt + 1] : null;

let failures = 0;
function check(name: string, pass: boolean, detail: unknown = "") {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`,
  );
}

/** Prose where the old side of each edited paragraph is far longer. */
const prose = (edited: boolean) =>
  Array.from({ length: 300 }, (_, k) => {
    if (k % 10 !== 4)
      return `Paragraph ${k} ${"stays the same ".repeat(k % 7)}`;
    return `Paragraph ${k} ${edited ? "is short now" : "went on and on ".repeat(12 + (k % 5) * 6)}`;
  }).join("\n\n") + "\n";

async function fixture() {
  const ws = await workspace(DIR);
  const git = (...args: string[]) =>
    exec("git", [
      "-C",
      ws.cwd,
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.com",
      ...args,
    ]);
  await git("init", "-q", "-b", "main");
  await writeFile(join(ws.cwd, FILE), prose(false));
  await git("add", "-A");
  await git("commit", "-q", "-m", "fixture base");
  await writeFile(join(ws.cwd, FILE), prose(true));
  await writeProjects(ws);
  return ws;
}

async function until<T>(
  what: string,
  probe: () => Promise<T | null | false>,
  ms = 60_000,
  every = 100,
): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const got = await probe();
    if (got) return got;
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const VIEW = `(() => {
  const row = [...document.querySelectorAll(".content-card td[data-dline]")]
    .find((e) => e.getBoundingClientRect().height > 0);
  for (let e = row; e; e = e.parentElement)
    if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) return e;
  return null;
})()`;

async function clickText(cdp: Session, text: string) {
  const at = await until(`control "${text}"`, () =>
    cdp.evaluate<{ x: number; y: number } | null>(`(() => {
      for (const e of document.querySelectorAll("button,[role=button],[role=tab]")) {
        const r = e.getBoundingClientRect();
        if (r.width > 8 && r.height > 8 && (e.innerText || "").includes(${JSON.stringify(text)}))
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      return null;
    })()`),
  );
  await cdp.click(at.x, at.y);
}

interface Level {
  rows: number;
  wrapped: number;
  worstPx: number;
  sidesPx: number;
}

/** Compares the two sides of every rendered row, and the sides as a whole. */
const level = (cdp: Session) =>
  cdp.evaluate<Level>(`(() => {
    const sides = ["left", "right"].map((s) => {
      const el = [...document.querySelectorAll('.content-card [data-split-side="' + s + '"]')]
        .find((e) => e.getBoundingClientRect().height > 0);
      return { el, rows: [...el.querySelectorAll("tr[data-srow]")].map((r) => r.getBoundingClientRect()) };
    });
    const [l, r] = sides;
    const gap = l.rows.map((a, i) =>
      Math.max(Math.abs(a.top - r.rows[i].top), Math.abs(a.bottom - r.rows[i].bottom)));
    return { rows: gap.length, wrapped: l.rows.filter((a) => a.height > 30).length,
      worstPx: Math.max(...gap, 0),
      sidesPx: Math.abs(l.el.querySelector("table").offsetHeight - r.el.querySelector("table").offsetHeight) };
  })()`);

async function checkLevel(cdp: Session, when: string) {
  await sleep(400);
  const l = await level(cdp);
  check(
    `both sides level: ${when}`,
    l.rows > 0 && l.wrapped > 0 && l.worstPx <= 0.5 && l.sidesPx <= 0.5,
    l,
  );
}

async function wheelTo(cdp: Session, fraction: number) {
  const { x, y } = await cdp.evaluate<{ x: number; y: number }>(`(() => {
    const r = ${VIEW}.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await until(
    `scroll to ${fraction}`,
    async () => {
      const left = await cdp.evaluate<number>(
        `(() => { const v = ${VIEW}; return (v.scrollHeight - v.clientHeight) * ${fraction} - v.scrollTop; })()`,
      );
      if (Math.abs(left) < 300) return true;
      await cdp.wheel(x, y, Math.sign(left) * Math.min(1500, Math.abs(left)));
      return false;
    },
    90_000,
    30,
  );
  await sleep(300);
}

async function selectMiddleLine(cdp: Session) {
  const p = await cdp.evaluate<{ x0: number; x1: number; y: number }>(`(() => {
    const v = ${VIEW}, b = v.getBoundingClientRect(), mid = b.top + b.height / 2;
    const td = [...v.querySelectorAll("td[data-dline]")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.top > mid && r.top < mid + 200;
    }).at(-1);
    const walk = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    r.selectNodeContents(walk.nextNode());
    const c = r.getClientRects()[0];
    const t = td.getBoundingClientRect();
    return { x0: c.left + 1, x1: Math.min(c.left + 110, t.right - 4), y: c.top + c.height / 2 };
  })()`);
  const mouse = (type: string, x: number) =>
    cdp.send("Input.dispatchMouseEvent", {
      type,
      x,
      y: p.y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await mouse("mousePressed", p.x0);
  for (let k = 1; k <= 6; k++)
    await mouse("mouseMoved", p.x0 + ((p.x1 - p.x0) * k) / 6);
  await mouse("mouseReleased", p.x1);
}

const DIALOG = `document.querySelector("[role=dialog][aria-label*=comment i]")`;

async function typeAndSubmit(cdp: Session, text: string) {
  await until(
    "the comment box",
    () => cdp.evaluate<boolean>(`!!${DIALOG}`),
    5000,
  );
  await sleep(300);
  await cdp.send("Input.insertText", { text });
  const enter = { key: "Enter", code: "Enter", vk: 13 };
  await cdp.keyEvent("rawKeyDown", enter, MOD.meta);
  await cdp.keyEvent("keyUp", enter, MOD.meta);
  await until(
    "the comment box to close",
    () => cdp.evaluate<boolean>(`!${DIALOG}`),
    5000,
  );
}

async function shot(cdp: Session, name: string) {
  if (!shotsDir) return;
  await mkdir(shotsDir, { recursive: true });
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  await writeFile(
    join(shotsDir, `${name}.png`),
    Buffer.from(r.result.data, "base64"),
  );
}

const config = { view: "split", whitespace: false, fontSize: 13 } as const;

async function run(cdp: Session) {
  await clickText(cdp, "Diffs");
  await sleep(600);
  await clickText(cdp, FILE);
  await until("the diff", () => cdp.evaluate<boolean>(`!!${VIEW}`));

  for (const lines of ["changes", "all"] as const) {
    await applyConfig(cdp, { ...config, lines, wrap: true });
    for (const fraction of [0, 0.5, 0.95]) {
      await wheelTo(cdp, fraction);
      await checkLevel(cdp, `${lines} @${fraction * 100}%`);
      await shot(cdp, `${lines}-${fraction}`);
    }
  }

  await wheelTo(cdp, 0.5);
  await selectMiddleLine(cdp);
  await typeAndSubmit(cdp, "a note between the rows");
  await checkLevel(cdp, "with a comment");
  await shot(cdp, "comment");

  const size = await cdp.evaluate<{ width: number; height: number }>(
    `({ width: innerWidth, height: innerHeight })`,
  );
  for (const delta of [-260, 200]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: size.width + delta,
      height: size.height,
      deviceScaleFactor: 0,
      mobile: false,
    });
    await checkLevel(cdp, `window ${delta}px`);
  }
  await cdp.send("Emulation.clearDeviceMetricsOverride");

  await applyConfig(cdp, { ...config, lines: "all", wrap: true, fontSize: 16 });
  await checkLevel(cdp, "after a font size change");

  await applyConfig(cdp, { ...config, lines: "all", wrap: false });
  await sleep(400);
  const flat = await level(cdp);
  check(
    "turning wrap off drops the extra height",
    flat.rows > 0 && flat.worstPx <= 0.5 && flat.wrapped <= 1,
    flat,
  );
}

async function main() {
  const ws = await fixture();
  await stop(PORT).catch(() => undefined);
  console.log("launching…");
  await launch({
    port: PORT,
    repo: REPO,
    mode: "dev",
    home: ws.home,
    userDataDir: join(DIR, "user-data"),
  });
  const cdp = await until("the Plan window", () =>
    connect(PORT).catch(() => null),
  );
  try {
    await cdp.guard();
    await run(cdp);
  } finally {
    cdp.close();
    if (!keep) await stop(PORT).catch(() => undefined);
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  if (!keep) await stop(PORT).catch(() => undefined);
  process.exit(1);
});
