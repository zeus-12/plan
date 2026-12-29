#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for selecting text in a Markdown file's preview.
 *
 *   pnpm -C skills/control-plan exec tsx markdown-select-test.ts [--shots dir] [--keep]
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
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 9344;
const DIR = "/tmp/plan-markdown-select-fixture";
const shotsArg = process.argv.indexOf("--shots");
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null;

const NOTES = `# Select this heading

A paragraph with **bold words** and \`inline code\` in it.

- first list item
- second list item

| Name | Value |
| ---- | ----- |
| cell | other |

\`\`\`ts
const answer = 42;
\`\`\`
`;

let failures = 0;
function check(name: string, pass: boolean, detail: unknown) {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}  ${JSON.stringify(detail)}`);
}

interface Box {
  left: number;
  right: number;
  y: number;
}

const visible = `(e) => e.getBoundingClientRect().height > 0`;

async function boxOf(cdp: Session, finder: string): Promise<Box> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const box = await cdp
      .evaluate<Box | null>(
        `(() => {
          const el = ${finder};
          if (!el) return null;
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = range.getBoundingClientRect();
          const r = text.height > 0 ? text : el.getBoundingClientRect();
          return r.height > 0 ? { left: r.left, right: r.right, y: r.top + r.height / 2 } : null;
        })()`,
      )
      .catch(() => null);
    if (box) return box;
    await sleep(200);
  }
  throw new Error(`nothing on screen for ${finder}`);
}

async function clickOn(cdp: Session, finder: string) {
  const box = await boxOf(cdp, finder);
  await cdp.click((box.left + box.right) / 2, box.y);
  await sleep(500);
}

/** A real mouse drag, so CSS that blocks selection blocks it here too. */
async function dragSelect(cdp: Session, from: Box, to: Box): Promise<string> {
  await cdp.evaluate(`getSelection().removeAllRanges()`);
  const mouse = (type: string, x: number, y: number, buttons: number) =>
    cdp.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      buttons,
      button: "left",
      clickCount: 1,
      pointerType: "mouse",
    });
  const start = from.left + 1;
  const end = to.right - 1;
  await mouse("mousePressed", start, from.y, 1);
  for (let step = 1; step <= 10; step++) {
    const t = step / 10;
    await mouse(
      "mouseMoved",
      start + (end - start) * t,
      from.y + (to.y - from.y) * t,
      1,
    );
    await sleep(20);
  }
  await mouse("mouseReleased", end, to.y, 0);
  await sleep(200);
  return cdp.evaluate<string>(`getSelection().toString()`);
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

async function openPreview(cdp: Session) {
  await clickOn(
    cdp,
    `[...document.querySelectorAll("body *")].find((e) => e.children.length === 0 && e.textContent.trim() === "repo" && e.getBoundingClientRect().left < 300 && e.getBoundingClientRect().height > 0)`,
  );
  await clickOn(
    cdp,
    `[...document.querySelectorAll("[role=tab]")].find((e) => e.innerText.trim() === "Files")`,
  );
  await clickOn(
    cdp,
    `[...document.querySelectorAll("button[title]")].filter(${visible}).find((b) => b.title.endsWith("notes.md"))`,
  );
  await clickOn(
    cdp,
    `[...document.querySelectorAll("button")].filter(${visible}).find((b) => b.innerText.trim() === "Preview")`,
  );
}

async function selectionChecks(cdp: Session) {
  const find = (selector: string) =>
    boxOf(
      cdp,
      `[...document.querySelectorAll(${JSON.stringify(selector)})].find(${visible})`,
    );
  const heading = await find("h1");
  const cases: [string, string, string][] = [
    ["heading", "h1", "Select this heading"],
    ["list item", "li", "first list item"],
    ["table cell", "td", "cell"],
  ];
  for (const [name, selector, want] of cases) {
    const box = await find(selector);
    const got = await dragSelect(cdp, box, box);
    check(`drag selects a ${name}`, got.trim() === want, got);
  }

  const code = await boxOf(
    cdp,
    `[...document.querySelectorAll("pre")].filter(${visible}).find((e) => e.textContent.includes("answer"))`,
  );
  const all = await dragSelect(cdp, heading, code);
  check(
    "one drag spans heading, paragraph, list, table and code",
    [
      "Select this heading",
      "bold words",
      "inline code",
      "second list item",
      "other",
      "const answer = 42;",
    ].every((text) => all.includes(text)),
    all,
  );
  await shot(cdp, "selected");
}

async function main() {
  const ws = await workspace(DIR);
  await exec("git", ["-C", ws.cwd, "init", "-q"]);
  await writeFile(join(ws.cwd, "notes.md"), NOTES);
  await exec("git", ["-C", ws.cwd, "add", "-A"]);
  await writeProjects(ws);
  await launch({
    port: PORT,
    repo: REPO,
    mode: "dev",
    home: ws.home,
    userDataDir: join(DIR, "user-data"),
  });
  let cdp: Session | null = null;
  try {
    for (let i = 0; i < 60 && !cdp; i++) {
      cdp = await connect(PORT).catch(() => null);
      if (!cdp) await sleep(500);
    }
    if (!cdp) throw new Error("no Plan window appeared on CDP");
    await openPreview(cdp);
    await selectionChecks(cdp);
  } catch (e) {
    if (cdp) await shot(cdp, "failure");
    throw e;
  } finally {
    cdp?.close();
    if (!process.argv.includes("--keep")) await stop(PORT);
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
