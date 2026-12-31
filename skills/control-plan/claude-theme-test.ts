#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for Claude following Plan's theme: a chat started under a
 * light theme is light, and switching theme recolours the running chat,
 * messages already on screen included.
 *
 *   pnpm -C skills/control-plan exec tsx claude-theme-test.ts [--shots dir] [--keep]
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
const PORT = 9351;
const DIR = "/tmp/plan-claude-theme-fixture";
const SESSION_ID = "00000000-0000-4000-8000-0000000000c1";
const NAMES: Record<string, string> = {
  [SESSION_ID]: "Theme Chat",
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

const PROMPT = "hello from the theme fixture";

/** Background luminance (0–255) Claude painted behind the old user message. */
const messageLuminance = (cdp: Session) =>
  cdp.evaluate<number | null>(`(() => {
    const row = [...document.querySelectorAll(".xterm-rows > div")]
      .find((r) => r.textContent.includes(${JSON.stringify(PROMPT)}));
    const span = [...(row?.querySelectorAll("span") ?? [])]
      .find((s) => s.textContent.includes("hello"));
    if (!span) return null;
    const c = getComputedStyle(span).backgroundColor.match(/[\\d.]+/g).map(Number);
    if (c.length === 4 && c[3] === 0) return null;
    return Math.round(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]);
  })()`);

async function expectMessage(
  cdp: Session,
  scheme: "light" | "dark",
  name: string,
) {
  const matches = (l: number | null) =>
    l != null && (scheme === "light" ? l > 160 : l < 100);
  const deadline = Date.now() + 8_000;
  let seen = await messageLuminance(cdp);
  while (!matches(seen) && Date.now() < deadline) {
    await sleep(300);
    seen = await messageLuminance(cdp);
  }
  await shot(cdp, name);
  check(`${name}: old message is ${scheme}`, matches(seen), seen);
}

const TERMINAL_TEXT = `[...document.querySelectorAll(".xterm-rows > div")].map((r) => r.textContent.trim()).filter(Boolean).join("\\n")`;

async function pickTheme(cdp: Session, label: string) {
  await clickSelector(cdp, 'button[aria-label="Choose theme"]');
  await clickText(cdp, label);
}

async function fixture() {
  const ws = await workspace(DIR);
  await writeFile(
    join(ws.home, ".claude", "projects", ws.encoded, `${SESSION_ID}.jsonl`),
    JSON.stringify({
      cwd: ws.cwd,
      sessionId: SESSION_ID,
      version: "2.1.334",
      type: "user",
      uuid: "00000000-0000-4000-8000-0000000000a1",
      parentUuid: null,
      timestamp: "2026-12-01T00:00:00.000Z",
      message: { role: "user", content: PROMPT },
    }) + "\n",
  );
  const trusted = { hasTrustDialogAccepted: true };
  await writeFile(
    join(ws.home, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      projects: { [ws.cwd]: trusted, [`/private${ws.cwd}`]: trusted },
    }),
  );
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
         (e.innerText || "").includes(${JSON.stringify(NAMES[SESSION_ID])}))`,
      45_000,
    );
    if (!ready) throw new Error("fixture never rendered");

    await pickTheme(cdp, "Soft Light");
    await startChat(cdp, SESSION_ID);
    const argv = await claudeArgv(SESSION_ID);
    check(
      "Claude starts with theme auto",
      !!argv?.includes(`"theme":"auto"`),
      argv,
    );
    await cdp.key("j", { meta: true });
    await expectMessage(cdp, "light", "started-light");
    await pickTheme(cdp, "Vitesse Black");
    await expectMessage(cdp, "dark", "switched-to-darker");
    await pickTheme(cdp, "Soft Light");
    await expectMessage(cdp, "light", "switched-back-to-light");
    await pickTheme(cdp, "Vitesse Dark");
    await expectMessage(cdp, "dark", "switched-to-dark");

    await exec("pkill", ["-9", "-f", `^claude --resume ${SESSION_ID}`]);
    await waitFor(cdp, `${TERMINAL_TEXT}.includes("repo %")`, 5000);
    await pickTheme(cdp, "Soft Light");
    await sleep(1000);
    const text = await cdp.evaluate<string>(TERMINAL_TEXT);
    await shot(cdp, "switched-after-crash");
    check(
      "after Claude is killed, a switch types nothing into the shell",
      text.includes("repo %") && !text.includes("997"),
      text.slice(-160),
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
