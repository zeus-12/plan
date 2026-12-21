#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for reply times: hovering ANY finished assistant turn shows
 * when it was sent, not just the newest one.
 *
 *   pnpm -C skills/control-plan exec tsx reply-times-test.ts [--shots dir] [--keep]
 *
 * Builds its own HOME, so it never touches real chats.
 */

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { workspace, writeProjects } from "./src/fixture.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9343;
const DIR = "/tmp/plan-reply-times-fixture";
const SESSION_ID = "00000000-0000-4000-8000-0000000000dd";
const SESSION_NAME = "Reply Times Chat";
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

const id = (n: number) =>
  `00000000-0000-4000-9000-0000000000${String(n).padStart(2, "0")}`;
const at = (n: number) => `2026-12-01T0${n}:00:00.000Z`;

async function fixture() {
  const ws = await workspace(DIR);
  const base = { cwd: ws.cwd, sessionId: SESSION_ID, version: "2.1.335" };
  const prompt = (n: number, parent: string | null, text: string) => ({
    ...base,
    type: "user",
    uuid: id(n),
    parentUuid: parent,
    timestamp: at(n),
    promptSource: "typed",
    message: { role: "user", content: text },
  });
  const reply = (n: number, text: string) => ({
    ...base,
    type: "assistant",
    uuid: id(n),
    parentUuid: id(n - 1),
    timestamp: at(n),
    message: {
      id: `msg_${n}`,
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "text", text }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const rows = [
    prompt(1, null, "first question"),
    reply(2, "First answer."),
    prompt(3, id(2), "second question"),
    reply(4, "Second answer."),
    prompt(5, id(4), "third question"),
    reply(6, "Third answer."),
  ];
  await writeFile(
    join(ws.home, ".claude", "projects", ws.encoded, `${SESSION_ID}.jsonl`),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  await writeProjects(ws, { [SESSION_ID]: SESSION_NAME });
  return ws;
}

async function hoverMeta(cdp: Session, uuid: string, iso: string) {
  const at = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const row = document.querySelector('[data-msg-row="${uuid}"]');
    if (!row) return null;
    row.scrollIntoView({ block: "center" });
    const r = row.getBoundingClientRect();
    return { x: Math.round(r.left + 40), y: Math.round(r.top + 8) };
  })()`);
  if (!at) return null;
  await sleep(300);
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: at.x,
    y: at.y,
  });
  await sleep(400);
  return cdp.evaluate<{
    time: string;
    matches: boolean;
    opacity: string;
  } | null>(`(() => {
    const row = document.querySelector('[data-msg-row="${uuid}"]');
    const span = row?.querySelector("[data-find-skip] span[title]");
    if (!span) return null;
    return {
      time: span.innerText.trim(),
      matches: span.title === new Date(${JSON.stringify(iso)}).toLocaleString(),
      opacity: getComputedStyle(span.parentElement).opacity,
    };
  })()`);
}

async function transcriptView(cdp: Session) {
  console.log("— transcript view");
  await sidebarTab(cdp, "Chat");
  await clickText(cdp, SESSION_NAME, 2500);
  const ready = await waitFor<boolean>(
    cdp,
    `[...document.querySelectorAll(".chat-transcript")].some((r) => r.innerText.includes("Third answer."))`,
  );
  check("transcript rendered", ready === true);
  for (const [n, label] of [
    [2, "first"],
    [4, "second"],
    [6, "newest"],
  ] as const) {
    const meta = await hoverMeta(cdp, id(n), at(n));
    await shot(cdp, `reply-time-${label}`);
    check(
      `hovering the ${label} reply shows its time`,
      meta != null &&
        meta.opacity === "1" &&
        meta.time.length > 0 &&
        meta.matches,
      meta,
    );
  }
  for (const n of [1, 3, 5]) {
    const meta = await hoverMeta(cdp, id(n), at(n));
    check(
      `user prompt ${n} still shows its time`,
      meta?.opacity === "1" && meta.matches,
      meta,
    );
  }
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
