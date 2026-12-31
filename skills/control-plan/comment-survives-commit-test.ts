#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for unsent diff comments: staging, committing and later edits
 * may hide a comment's highlight, but only sending or deleting removes it.
 *
 *   pnpm -C skills/control-plan exec tsx comment-survives-commit-test.ts [--keep] [--shots <dir>]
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
import { workspace, writeProjects } from "./src/fixture.ts";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9357;
const DIR = "/tmp/plan-comment-survives-commit-fixture";
const FILE = "mixed.ts";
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

const stored = (cdp: Session) =>
  cdp.evaluate<string[]>(`Object.entries(localStorage)
  .filter(([k]) => k.startsWith("plan.annotations."))
  .flatMap(([, v]) => Object.values(JSON.parse(v).byFile).flat().map((a) => a.comment))`);
const tabOpen = (cdp: Session) => cdp.evaluate<boolean>(`!!${VIEW}`);
const S = {
  viewMode: "split",
  lineWrap: false,
  hideUnchanged: false,
  fontSize: 13,
};

async function exact(cdp: Session, text: string) {
  const at = await until(
    `button ${text}`,
    () =>
      cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const e = [...document.querySelectorAll("button")].find((b) => b.innerText.trim().startsWith(${JSON.stringify(text)}) && !b.disabled && b.getBoundingClientRect().height > 0);
    if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 };
  })()`),
    10000,
  );
  await cdp.click(at.x, at.y);
}

const painted = (cdp: Session) =>
  cdp.evaluate<number>(
    `${VIEW}?.querySelectorAll("[data-ann-id]").length ?? 0`,
  );

async function commitInApp(cdp: Session) {
  await cdp.evaluate(
    `document.querySelector('textarea[placeholder^="Message"]').focus()`,
  );
  await cdp.send("Input.insertText", { text: "msg" });
  await sleep(200);
  await exact(cdp, "Commit");
  await sleep(2500);
}

const center = (selector: string) => `(() => {
  const e = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((b) => b.getBoundingClientRect().height > 0);
  if (!e) return null;
  const r = e.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`;

async function goToComment(cdp: Session, text: string) {
  const point = (what: string, expr: string) =>
    until(
      what,
      () => cdp.evaluate<{ x: number; y: number } | null>(expr),
      5000,
    );
  const chip = await point(
    "the comment chip",
    center('button[title="Show the comments"]'),
  );
  await cdp.click(chip.x, chip.y);
  const row = await point(
    `the list row "${text}"`,
    `(() => {
      const e = [...(document.querySelector('button[title="Clear all comments"]')?.closest(".absolute")?.querySelectorAll("div") ?? [])]
        .find((d) => d.childElementCount === 0 && d.innerText === ${JSON.stringify(text)} && d.getBoundingClientRect().height > 0);
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: r.left + 5, y: r.top + r.height / 2 };
    })()`,
  );
  // The real pointer can cross the window and end the hover, so hover per try.
  const go = await until(
    "Go to this comment",
    async () => {
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...row,
      });
      await sleep(100);
      return cdp.evaluate<{ x: number; y: number } | null>(
        center('button[title="Go to this comment"]'),
      );
    },
    5000,
  );
  await shot(cdp, "chip-after-commit");
  await cdp.click(go.x, go.y);
  await sleep(1500);
  await shot(cdp, "go-to-after-commit");
}

const openTabs = (cdp: Session) =>
  cdp.evaluate<string>(`Object.entries(localStorage)
    .filter(([k]) => k.startsWith("plan.tabs."))
    .map(([, v]) => v).join()`);

async function main() {
  const ws = await fixture();
  const git = (...args: string[]) => exec("git", ["-C", ws.cwd, ...args]);
  const edit = async (text: string) => {
    await writeFile(join(ws.cwd, FILE), text);
    await sleep(1500);
  };
  await git("config", "user.name", "fixture");
  await git("config", "user.email", "fixture@example.com");
  await stop(PORT).catch(() => undefined);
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
  const comment = async (text: string) => {
    await openDiff(cdp, S);
    await selectMiddleLine(cdp);
    await typeAndSubmit(cdp, text);
    await sleep(300);
    check(`${text}: highlighted when added`, (await painted(cdp)) > 0);
  };
  const kept = async (text: string, step: string) => {
    const all = await stored(cdp);
    check(`${text}: kept after ${step}`, all.join() === text, all);
  };
  try {
    await cdp.guard();

    await comment("partly-staged");
    await exact(cdp, "Stage");
    await sleep(1500);
    await edit(source(1) + "const later = 1;\n");
    await commitInApp(cdp);
    await kept("partly-staged", "an in-app commit");
    check("partly-staged: diff is still open", await tabOpen(cdp));
    check(
      "partly-staged: no highlight on unrelated text",
      (await painted(cdp)) === 0,
    );
    await shot(cdp, "partly-staged-committed");

    await git("commit", "-qam", "clean");
    await edit(source(2));
    await comment("outside-commit");
    await edit("const top = 1;\n" + source(3));
    await kept("outside-commit", "an edit above it");
    check(
      "outside-commit: highlight hidden while its text moved",
      (await painted(cdp)) === 0,
    );
    await goToComment(cdp, "outside-commit");
    check(
      "outside-commit: go to stays on the diff without an editor",
      await cdp.evaluate<boolean>(`!!${VIEW} && !${DIALOG}`),
    );
    await edit(source(2));
    check(
      "outside-commit: highlight back once its text is",
      (await painted(cdp)) > 0,
    );
    await goToComment(cdp, "outside-commit");
    check(
      "outside-commit: go to opens the editor on the highlight",
      await cdp.evaluate<boolean>(`!!${DIALOG}`),
    );
    const escape = { key: "Escape", code: "Escape", vk: 27 };
    await cdp.keyEvent("rawKeyDown", escape);
    await cdp.keyEvent("keyUp", escape);
    await git("commit", "-qam", "three");
    await sleep(2500);
    await kept("outside-commit", "a commit outside the app");

    const many = Array.from({ length: 400 }, (_, i) =>
      join(ws.cwd, `z${i}.ts`),
    );
    await Promise.all(many.map((f) => writeFile(f, source(0))));
    await git("add", "-A");
    await git("commit", "-qm", "many");
    await Promise.all(many.map((f) => writeFile(f, source(1))));
    await edit(source(4));
    await sleep(2500);
    await comment("busy-repo");
    await exact(cdp, "Stage");
    await sleep(4000);
    await kept("busy-repo", "staging");
    check(
      "busy-repo: highlighted in the staged diff",
      (await painted(cdp)) > 0,
    );
    await commitInApp(cdp);
    await sleep(3000);
    await kept("busy-repo", "committing");

    await goToComment(cdp, "busy-repo");
    const tabs = await openTabs(cdp);
    check(
      "busy-repo: go to opens the file once committed",
      tabs.includes('"kind":"file"') && !tabs.includes('"kind":"diff"'),
      tabs,
    );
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
