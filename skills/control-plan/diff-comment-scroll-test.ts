#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for the reader's place in a diff: adding, editing and deleting
 * a comment must leave the lines on screen where they were.
 *
 *   pnpm -C skills/control-plan exec tsx diff-comment-scroll-test.ts [--keep] [--shots <dir>] [--only layout]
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
const PORT = 9351;
const DIR = "/tmp/plan-diff-comment-scroll-fixture";
const FILE = "mixed.ts";
const TOLERANCE_PX = 2;
const keep = process.argv.includes("--keep");
const layoutOnly = process.argv.join(" ").includes("--only layout");
const shotsAt = process.argv.indexOf("--shots");
const shotsDir = shotsAt > 0 ? process.argv[shotsAt + 1] : null;

let failures = 0;
function check(name: string, pass: boolean, detail: unknown = "") {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`,
  );
}

/** Short lines first, long ones later, so no single mean fits every region. */
const source = (rev: number) =>
  Array.from({ length: 1500 }, (_, k) => {
    const words = k < 700 ? 2 : k % 3 === 0 ? 70 : 12;
    const value = k % 60 === 5 ? k + rev : k;
    return `const value${k} = ${value}; // ${"lorem ipsum ".repeat(words / 2)}`;
  }).join("\n") + "\n";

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
  await writeFile(join(ws.cwd, FILE), source(0));
  await git("add", "-A");
  await git("commit", "-q", "-m", "fixture base");
  await writeFile(join(ws.cwd, FILE), source(1));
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

async function openDiff(cdp: Session, settings: Record<string, unknown>) {
  await cdp.evaluate(`(() => {
    for (const k of Object.keys(localStorage))
      if (k.startsWith("plan.annotations.")) localStorage.removeItem(k);
    localStorage.setItem("plan-settings", ${JSON.stringify(JSON.stringify(settings))});
    location.reload();
  })()`);
  await sleep(1000);
  await clickText(cdp, "Diffs");
  await sleep(600);
  await clickText(cdp, FILE);
  await until("the diff", () => cdp.evaluate<boolean>(`!!${VIEW}`));
  await sleep(800);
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

interface Mark {
  dline: string;
  y: number;
}

/** The topmost fully visible line: nothing inserted below it may move it. */
const topLine = (cdp: Session) =>
  cdp.evaluate<Mark>(`(() => {
    const v = ${VIEW}, top = v.getBoundingClientRect().top;
    const td = [...v.querySelectorAll("td[data-dline]")]
      .find((e) => e.getBoundingClientRect().top >= top);
    return { dline: td.dataset.dline, y: td.getBoundingClientRect().top };
  })()`);

async function moved(cdp: Session, from: Mark): Promise<number | string> {
  await sleep(400);
  const y = await cdp.evaluate<number | null>(
    `${VIEW}.querySelector('td[data-dline="${from.dline}"]')?.getBoundingClientRect().top ?? null`,
  );
  return y === null ? "line no longer rendered" : Math.round(y - from.y);
}

const held = (d: number | string) =>
  typeof d === "number" && Math.abs(d) <= TOLERANCE_PX;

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

/** Clicks where the card is really on top: the comments chip can cover part. */
async function openCard(cdp: Session) {
  const at = await until(
    "a comment card on screen",
    () =>
      cdp.evaluate<{ x: number; y: number } | null>(`(() => {
      for (const card of ${VIEW}.querySelectorAll("[data-ann-card]")) {
        const r = card.getBoundingClientRect(), y = r.top + r.height / 2;
        for (let x = r.left + 20; x < Math.min(r.right, innerWidth); x += 20)
          if (card.contains(document.elementFromPoint(x, y))) return { x, y };
      }
      return null;
    })()`),
    5000,
  );
  await cdp.click(at.x, at.y);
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

async function scenario(cdp: Session, viewMode: string, lineWrap: boolean) {
  const label = `${viewMode}${lineWrap ? " wrapped" : ""}`;
  await openDiff(cdp, {
    viewMode,
    lineWrap,
    hideUnchanged: false,
    fontSize: 13,
  });
  for (const fraction of [0.3, 0.6, 0.9]) {
    const where = `${label} @${fraction * 100}%`;
    await wheelTo(cdp, fraction);
    let mark = await topLine(cdp);
    await shot(cdp, `${label}-${fraction}-before`.replaceAll(" ", "-"));
    await selectMiddleLine(cdp);
    await typeAndSubmit(cdp, `note at ${fraction}`);
    let d = await moved(cdp, mark);
    await shot(cdp, `${label}-${fraction}-after`.replaceAll(" ", "-"));
    check(`${where}: add keeps the place`, held(d), d);
    if (!held(d)) continue;

    mark = await topLine(cdp);
    await openCard(cdp);
    await typeAndSubmit(cdp, " plus a longer remark".repeat(5));
    d = await moved(cdp, mark);
    check(`${where}: edit keeps the place`, held(d), d);
  }

  await openCard(cdp).catch(() => undefined);
  const del = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const b = [...(${DIALOG}?.querySelectorAll("button") ?? [])]
      .find((b) => /delete/i.test(b.getAttribute("aria-label") + b.title));
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!del) return check(`${label}: delete keeps the place`, false, "no card");
  const mark = await topLine(cdp);
  await cdp.click(del.x, del.y);
  const d = await moved(cdp, mark);
  check(`${label}: delete keeps the place`, held(d), d);
}

/** A comment made in one view must not pull the other back to an old place. */
async function viewSwitch(cdp: Session) {
  const config = (view: "split" | "unified") =>
    applyConfig(cdp, {
      view,
      lines: "all",
      wrap: false,
      whitespace: false,
      fontSize: 13,
    });
  await config("split");
  await wheelTo(cdp, 0.1);
  await config("unified");
  await wheelTo(cdp, 0.8);
  await selectMiddleLine(cdp);
  await typeAndSubmit(cdp, "made in unified");
  const before = Number((await topLine(cdp)).dline);
  await config("split");
  await sleep(400);
  const lines = Number((await topLine(cdp)).dline) - before;
  // Split puts a removed line beside its replacement, so it has fewer rows.
  check("switching view stays nearby", Math.abs(lines) <= 60, { lines });
}

/** The same promise for the other things that change row heights. */
async function layoutChanges(cdp: Session) {
  await openDiff(cdp, {
    viewMode: "split",
    lineWrap: true,
    hideUnchanged: false,
    fontSize: 13,
  });
  const size = await cdp.evaluate<{ width: number; height: number }>(
    `({ width: innerWidth, height: innerHeight })`,
  );
  await wheelTo(cdp, 0.6);
  let mark = await topLine(cdp);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: size.width - 160,
    height: size.height,
    deviceScaleFactor: 0,
    mobile: false,
  });
  let d = await moved(cdp, mark);
  // The line's own rows rewrap, so allow the top line to move within itself.
  check("narrowing the window keeps the place", nearby(d), d);
  await cdp.send("Emulation.clearDeviceMetricsOverride");
  await sleep(400);

  await wheelTo(cdp, 0.7);
  mark = await topLine(cdp);
  const z = { key: "Ω", code: "KeyZ", vk: 90 };
  await cdp.keyEvent("rawKeyDown", z, MOD.alt);
  await cdp.keyEvent("keyUp", z, MOD.alt);
  d = await moved(cdp, mark);
  check("turning wrap off keeps the place", nearby(d), d);
}

const nearby = (d: number | string) =>
  typeof d === "number" && Math.abs(d) <= 250;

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
    if (!layoutOnly)
      for (const viewMode of ["split", "unified"])
        for (const lineWrap of [false, true])
          await scenario(cdp, viewMode, lineWrap);
    await layoutChanges(cdp);
    await viewSwitch(cdp);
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
