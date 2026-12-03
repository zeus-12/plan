#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for the Files tab's file list.
 *
 *   pnpm -C skills/control-plan exec tsx files-tab-test.ts [--shots dir] [--keep]
 *
 * Builds its own HOME, so it never touches real projects.
 */

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { encodeCwd, workspace } from "./src/fixture.ts";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9339;
const DIR = "/tmp/plan-files-tab-fixture";
const LIMIT = 20000;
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

async function clickText(cdp: Session, text: string, settleMs = 1500) {
  const hit = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const want = ${JSON.stringify(text)};
    return [...document.querySelectorAll("button,[role=button]")]
      .map((e) => { const r = e.getBoundingClientRect();
        return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2),
                 w: r.width, h: r.height, text: (e.innerText||"").trim() }; })
      .filter((e) => e.w > 8 && e.h > 8 && e.text.split("\\n")[0] === want)[0] ?? null;
  })()`);
  if (!hit) {
    const seen = await cdp.evaluate<string[]>(
      `[...document.querySelectorAll("button,[role=button]")].map((e) => (e.innerText || "").trim().split("\\n")[0]).filter(Boolean)`,
    );
    throw new Error(
      `no control matching ${JSON.stringify(text)}; saw ${JSON.stringify(seen)}`,
    );
  }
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

const visibleFilesPanel = `[...document.querySelectorAll("[role=tabpanel]")]
  .find((p) => p.getBoundingClientRect().height > 0 && p.querySelector('input[placeholder="Filter files…"]'))`;

const fileRows = (cdp: Session) =>
  waitFor<{ rows: string[]; footer: string }>(
    cdp,
    `(() => {
      const panel = ${visibleFilesPanel};
      if (!panel) return null;
      const rows = [...panel.querySelectorAll("button[title]")].map((b) => b.title);
      if (rows.length === 0) return null;
      return { rows, footer: panel.innerText.includes("files listed") ? panel.innerText.split("\\n").pop() : "" };
    })()`,
  );

async function writeMany(dir: string, count: number) {
  for (let d = 0; d * 1000 < count; d++) {
    const sub = join(dir, `d${d}`);
    await mkdir(sub, { recursive: true });
    const n = Math.min(1000, count - d * 1000);
    await Promise.all(
      Array.from({ length: n }, (_, k) => writeFile(join(sub, `f${k}.o`), "")),
    );
  }
}

async function fixture() {
  const ws = await workspace(DIR);
  const repo = ws.cwd;
  const put = async (rel: string) => {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await writeFile(join(repo, rel), "x\n");
  };
  await exec("git", ["-C", repo, "init", "-q"]);
  await writeFile(
    join(repo, ".gitignore"),
    "native/.build/\n.claude/worktrees/\n",
  );
  await put("src/main.ts");
  await put("README.md");
  await put("build/entitlements.plist");
  await put(".claude/settings.json");
  await writeMany(join(repo, ".claude/worktrees/wt/native/.build"), LIMIT + 1);
  await writeMany(join(repo, "native/.build"), 5000);

  const big = join(DIR, "big");
  await writeMany(big, LIMIT + 10);

  await writeFile(
    join(ws.home, ".plan", "projects.json"),
    JSON.stringify({
      manualCwds: [repo, big],
      archivedEncoded: [],
      archivedSessions: [],
      sessionNames: {},
    }),
  );
  await mkdir(join(ws.home, ".claude", "projects", encodeCwd(big)), {
    recursive: true,
  });
  return ws;
}

async function openProject(cdp: Session, name: string) {
  const hit = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const el = [...document.querySelectorAll("body *")].find((e) =>
      e.children.length === 0 && (e.textContent || "").trim() === ${JSON.stringify(name)} &&
      e.getBoundingClientRect().left < 300 && e.getBoundingClientRect().height > 0);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (!hit) throw new Error(`no project ${name} in the sidebar`);
  await cdp.click(hit.x, hit.y);
  await sleep(1500);
}

async function main() {
  const ws = await fixture();
  await stop(PORT).catch(() => undefined);
  await sweep();
  console.log("launching…");
  await launch({
    port: PORT,
    repo: REPO,
    mode: "dev",
    home: ws.home,
    userDataDir: join(DIR, "user-data"),
  });
  const cdp = await connectWhenReady();
  try {
    const ready = await waitFor<boolean>(
      cdp,
      `[...document.querySelectorAll("[role=tab]")].some((e) => (e.innerText || "").trim() === "Files")`,
      60_000,
    );
    if (!ready) throw new Error("app never rendered");

    console.log("— repo with ignored build output past the limit");
    await openProject(cdp, "repo");
    await sidebarTab(cdp, "Files");
    const top = await fileRows(cdp);
    await shot(cdp, "repo-top");
    check(
      "top level lists the repo's real files",
      JSON.stringify(top?.rows) ===
        JSON.stringify([".claude", "build", "src", ".gitignore", "README.md"]),
      top?.rows,
    );
    check("no truncation footer", top?.footer === "", top?.footer);

    await clickText(cdp, ".claude", 600);
    await clickText(cdp, "src", 600);
    const open = await fileRows(cdp);
    await shot(cdp, "repo-expanded");
    check(
      ".claude holds only settings.json (worktrees are ignored)",
      open?.rows.includes(".claude/settings.json") === true &&
        !open.rows.some((r) => r.startsWith(".claude/worktrees")),
      open?.rows,
    );
    check("src/main.ts is listed", open?.rows.includes("src/main.ts") === true);

    console.log("— non-git folder past the limit");
    await openProject(cdp, "big");
    await sidebarTab(cdp, "Files");
    const big = await fileRows(cdp);
    await shot(cdp, "big-truncated");
    check(
      "truncation footer shows",
      big?.footer.startsWith("Only 20,000 files listed") === true,
      big?.footer,
    );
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
