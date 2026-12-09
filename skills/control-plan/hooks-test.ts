#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for Settings → "Disable all hooks": flipping the switch makes
 * the next chat start Claude with `--settings {"disableAllHooks":true}`, and a
 * chat started before the flip has no such flag.
 *
 *   pnpm -C skills/control-plan exec tsx hooks-test.ts [--shots dir] [--keep]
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
const PORT = 9344;
const DIR = "/tmp/plan-hooks-fixture";
const BEFORE_ID = "00000000-0000-4000-8000-0000000000c1";
const AFTER_ID = "00000000-0000-4000-8000-0000000000c2";
const NAMES: Record<string, string> = {
  [BEFORE_ID]: "Hooks On Chat",
  [AFTER_ID]: "Hooks Off Chat",
};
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

async function clickSelector(cdp: Session, selector: string, settleMs = 500) {
  const hit = await waitFor<{ x: number; y: number }>(
    cdp,
    `(() => {
      const e = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((e) => e.getBoundingClientRect().height > 0);
      if (!e) return null;
      e.scrollIntoView({ block: "center" });
      const r = e.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`,
    5000,
  );
  if (!hit) throw new Error(`nothing visible matches ${selector}`);
  await cdp.click(hit.x, hit.y);
  await sleep(settleMs);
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

/** The argv of the Claude process running `sessionId`, as the OS reports it. */
async function claudeArgv(sessionId: string): Promise<string | null> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const { stdout } = await exec("ps", ["-axww", "-o", "command="]);
    const line = stdout
      .split("\n")
      .find(
        (l) =>
          l.includes(`--resume ${sessionId}`) && !l.includes("CLAUDE_CODE_"),
      );
    if (line) return line.trim();
    await sleep(500);
  }
  return null;
}

async function startChat(cdp: Session, sessionId: string) {
  await clickText(cdp, NAMES[sessionId], 2000);
  await cdp.key("l", { meta: true });
}

async function setHooksSwitch(cdp: Session, on: boolean) {
  await clickSelector(cdp, 'button[aria-label="Settings"]');
  const sw = 'button[aria-label="Disable all hooks"]';
  const state = () =>
    cdp.evaluate<string | null>(
      `document.querySelector(${JSON.stringify(sw)})?.getAttribute("aria-checked") ?? null`,
    );
  if ((await state()) !== String(on)) await clickSelector(cdp, sw, 300);
  await shot(cdp, `settings-hooks-${on ? "off" : "on"}`);
  check(`switch reads ${on}`, (await state()) === String(on));
  await cdp.key("Escape");
  await sleep(400);
}

async function fixture() {
  const ws = await workspace(DIR);
  for (const sessionId of [BEFORE_ID, AFTER_ID]) {
    const base = { cwd: ws.cwd, sessionId, version: "2.1.334" };
    const rows = [
      {
        ...base,
        type: "user",
        uuid: `${sessionId.slice(0, -2)}a1`,
        parentUuid: null,
        timestamp: "2026-12-01T00:00:00.000Z",
        message: { role: "user", content: "hello" },
      },
    ];
    await writeFile(
      join(ws.home, ".claude", "projects", ws.encoded, `${sessionId}.jsonl`),
      rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
  }
  await writeProjects(ws, NAMES);
  return ws;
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
         (e.innerText || "").includes(${JSON.stringify(NAMES[BEFORE_ID])}))`,
      45_000,
    );
    if (!ready) throw new Error("fixture never rendered");

    await setHooksSwitch(cdp, false);
    await startChat(cdp, BEFORE_ID);
    const before = await claudeArgv(BEFORE_ID);
    check(
      "switch off: Claude starts without disableAllHooks",
      before != null && !before.includes("disableAllHooks"),
      before,
    );

    await setHooksSwitch(cdp, true);
    await startChat(cdp, AFTER_ID);
    const after = await claudeArgv(AFTER_ID);
    check(
      'switch on: Claude starts with --settings {"disableAllHooks":true}',
      after?.includes(`--settings {"disableAllHooks":true}`) === true,
      after,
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
  await stop(PORT).catch(() => undefined);
  await sweep();
  process.exit(1);
});
