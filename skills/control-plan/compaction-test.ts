#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for the compaction divider: the summary Claude Code writes
 * after compacting shows as a "Compacted" line that expands to the summary.
 *
 *   pnpm -C skills/control-plan exec tsx compaction-test.ts [--shots dir] [--keep]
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
const PORT = 9341;
const DIR = "/tmp/plan-compaction-fixture";
const SESSION_ID = "00000000-0000-4000-8000-0000000000cc";
const SESSION_NAME = "Compaction Chat";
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

const SUMMARY_UUID = "00000000-0000-4000-9000-000000000004";

async function fixture() {
  const ws = await workspace(DIR);
  const base = { cwd: ws.cwd, sessionId: SESSION_ID, version: "2.1.335" };
  const id = (n: number) =>
    `00000000-0000-4000-9000-0000000000${String(n).padStart(2, "0")}`;
  const at = (n: number) =>
    `2026-12-01T00:00:${String(n).padStart(2, "0")}.000Z`;
  const rows = [
    {
      ...base,
      type: "user",
      uuid: id(1),
      parentUuid: null,
      timestamp: at(1),
      promptSource: "typed",
      message: { role: "user", content: "measure the ram" },
    },
    {
      ...base,
      type: "assistant",
      uuid: id(2),
      parentUuid: id(1),
      timestamp: at(2),
      message: {
        id: "msg_2",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: "It sits at 1.2 GB loaded." }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    {
      ...base,
      type: "system",
      subtype: "compact_boundary",
      content: "Conversation compacted",
      uuid: id(3),
      parentUuid: null,
      logicalParentUuid: id(2),
      timestamp: at(3),
      compactMetadata: {
        trigger: "auto",
        preTokens: 232558,
        durationMs: 33858,
      },
    },
    {
      ...base,
      type: "user",
      uuid: SUMMARY_UUID,
      parentUuid: id(3),
      isCompactSummary: true,
      isVisibleInTranscriptOnly: true,
      timestamp: at(4),
      message: {
        role: "user",
        content:
          "This session is being continued from a previous conversation that ran out of context.\n\n<system-reminder>\n<tools-used-before-summary>Bash, Read</tools-used-before-summary>\n</system-reminder>\nSummary:\n1. Primary Request and Intent:\n   - Measure the installed app's RAM.\n2. Pending Tasks:\n   - Re-measure on the current build.",
      },
    },
    {
      ...base,
      type: "user",
      uuid: id(5),
      parentUuid: SUMMARY_UUID,
      timestamp: at(5),
      promptSource: "typed",
      message: { role: "user", content: "ok now unload them all" },
    },
  ];
  await writeFile(
    join(ws.home, ".claude", "projects", ws.encoded, `${SESSION_ID}.jsonl`),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  await writeProjects(ws, { [SESSION_ID]: SESSION_NAME });
  return ws;
}

const PANEL = `(() => {
  const row = document.querySelector('[data-msg-row="${SUMMARY_UUID}"]');
  const grid = row?.querySelector("button")?.parentElement?.nextElementSibling;
  return grid ? Math.round(grid.getBoundingClientRect().height) : -1;
})()`;

async function frames(cdp: Session, name: string, x: number, y: number) {
  if (!SHOTS) return;
  const dir = join(SHOTS, `${name}-frames`);
  await mkdir(dir, { recursive: true });
  await cdp.send("Animation.enable");
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
  await cdp.click(x, y);
  const lines: string[] = [];
  let last = Date.now();
  for (let i = 0; i < 40; i++) {
    const res = await cdp.send("Page.captureScreenshot", { format: "png" });
    const file = `${String(i).padStart(3, "0")}.png`;
    await writeFile(join(dir, file), Buffer.from(res.result.data, "base64"));
    const now = Date.now();
    lines.push(`file '${file}'`, `duration ${(now - last) / 1000}`);
    last = now;
  }
  await writeFile(join(dir, "concat.txt"), lines.join("\n") + "\n");
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 });
  await sleep(500);
}

async function transcriptView(cdp: Session) {
  console.log("— transcript view");
  await sidebarTab(cdp, "Chat");
  await clickText(cdp, SESSION_NAME, 2500);
  const seen = await waitFor<{
    divider: string;
    rawHidden: boolean;
    reminderHidden: boolean;
    centred: boolean;
    order: boolean;
  }>(
    cdp,
    `(() => {
      const root = [...document.querySelectorAll(".chat-transcript")]
        .find((r) => r.getBoundingClientRect().height > 0);
      if (!root || !root.innerText.includes("unload them all")) return null;
      const row = document.querySelector('[data-msg-row="${SUMMARY_UUID}"]');
      if (!row) return null;
      const btn = row.querySelector("button");
      const t = root.innerText;
      const rr = root.getBoundingClientRect(), br = btn.getBoundingClientRect();
      return {
        divider: btn.innerText.replace(/\\s+/g, " ").trim(),
        rawHidden: ![...root.querySelectorAll("[data-msg-row]")]
          .map((r) => (r === row ? btn.parentElement.innerText : r.innerText))
          .some((x) => x.includes("This session is being continued")),
        reminderHidden: !row.textContent.includes("system-reminder") && !row.textContent.includes("tools-used-before-summary"),
        centred: Math.abs((br.left + br.right) / 2 - (rr.left + rr.right) / 2) < 60,
        order: t.indexOf("1.2 GB") < t.indexOf("Compacted") && t.indexOf("Compacted") < t.indexOf("unload them all"),
      };
    })()`,
  );
  await sleep(800);
  await shot(cdp, "compaction-closed");
  check(
    "divider reads Compacted · 233k tokens · <time>",
    seen != null && /^Compacted 233k tokens · \w{3} \d+, /.test(seen.divider),
    seen,
  );
  check(
    "raw summary text shows only inside the collapsed panel",
    seen?.rawHidden === true,
    seen,
  );
  check(
    "system-reminder block never renders",
    seen?.reminderHidden === true,
    seen,
  );
  check(
    "divider sits centred between the turns",
    seen?.centred === true && seen.order,
    seen,
  );
  check("summary starts collapsed", (await cdp.evaluate<number>(PANEL)) === 0);

  const at = await cdp.evaluate<{ x: number; y: number }>(`(() => {
    const b = document.querySelector('[data-msg-row="${SUMMARY_UUID}"] button');
    b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  await sleep(300);
  if (SHOTS) await frames(cdp, "compaction-open", at.x, at.y);
  else {
    await cdp.click(at.x, at.y);
    await sleep(600);
  }
  const open = await cdp.evaluate<{
    h: number;
    text: string;
    expanded: string | null;
  }>(`(() => {
    const row = document.querySelector('[data-msg-row="${SUMMARY_UUID}"]');
    return {
      h: ${PANEL},
      text: row.innerText,
      expanded: row.querySelector("button").getAttribute("aria-expanded"),
    };
  })()`);
  await shot(cdp, "compaction-open");
  check(
    "click expands the summary",
    open.h > 40 &&
      open.expanded === "true" &&
      open.text.includes("Measure the installed app"),
    { h: open.h, expanded: open.expanded },
  );

  if (SHOTS) await frames(cdp, "compaction-close", at.x, at.y);
  else {
    await cdp.click(at.x, at.y);
    await sleep(600);
  }
  check("second click collapses it", (await cdp.evaluate<number>(PANEL)) === 0);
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
