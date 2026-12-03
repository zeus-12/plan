#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for what the human typed while Claude was mid-turn, and for
 * "!" bash output, in the chat transcript view.
 *
 *   pnpm -C skills/control-plan exec tsx midturn-test.ts [--shots dir] [--keep]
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
const PORT = 9339;
const DIR = "/tmp/plan-midturn-fixture";
const SESSION_ID = "00000000-0000-4000-8000-0000000000bb";
const SESSION_NAME = "Midturn Chat";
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

async function fixture() {
  const ws = await workspace(DIR);
  const base = { cwd: ws.cwd, sessionId: SESSION_ID, version: "2.1.335" };
  const id = (n: number) =>
    `00000000-0000-4000-9000-0000000000${String(n).padStart(2, "0")}`;
  const at = (n: number) =>
    `2026-12-01T00:00:${String(n).padStart(2, "0")}.000Z`;
  const assistant = (n: number, content: unknown[], stop: string) => ({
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
      content,
      stop_reason: stop,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const rows = [
    {
      ...base,
      type: "user",
      uuid: id(1),
      parentUuid: null,
      timestamp: at(1),
      promptSource: "typed",
      message: { role: "user", content: "restore the files work" },
    },
    assistant(
      2,
      [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Bash",
          input: { command: "git status", description: "Show status" },
        },
      ],
      "tool_use",
    ),
    {
      ...base,
      type: "user",
      uuid: id(3),
      parentUuid: id(2),
      timestamp: at(3),
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_1", content: "clean" },
        ],
      },
    },
    {
      ...base,
      type: "attachment",
      uuid: id(4),
      parentUuid: id(3),
      timestamp: at(4),
      attachment: {
        type: "queued_command",
        prompt: "btw so files dont show up anymore? i need files as well",
        commandMode: "prompt",
        origin: { kind: "human" },
        humanTurn: true,
      },
    },
    assistant(
      5,
      [{ type: "text", text: "Files are back on main." }],
      "end_turn",
    ),
    {
      ...base,
      type: "user",
      uuid: id(6),
      parentUuid: id(5),
      timestamp: at(6),
      message: {
        role: "user",
        content: "<bash-input> git push origin main</bash-input>",
      },
    },
    {
      ...base,
      type: "user",
      uuid: id(7),
      parentUuid: id(6),
      timestamp: at(7),
      message: {
        role: "user",
        content:
          "<bash-stdout>To https://example.com/plan.git\n   c2ffbbf..1c2c803  main -&gt; main</bash-stdout><bash-stderr></bash-stderr>",
      },
    },
    {
      ...base,
      type: "user",
      uuid: id(8),
      parentUuid: id(7),
      timestamp: at(8),
      message: { role: "user", content: "<bash-input> seq 1 30</bash-input>" },
    },
    {
      ...base,
      type: "user",
      uuid: id(9),
      parentUuid: id(8),
      timestamp: at(9),
      message: {
        role: "user",
        content: `<bash-stdout>${Array.from({ length: 30 }, (_, k) => `line-${k + 1}`).join("\n")}</bash-stdout><bash-stderr>warning: done</bash-stderr>`,
      },
    },
  ];
  await writeFile(
    join(ws.home, ".claude", "projects", ws.encoded, `${SESSION_ID}.jsonl`),
    rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
  await writeProjects(ws, { [SESSION_ID]: SESSION_NAME });
  return ws;
}

async function transcriptView(cdp: Session) {
  console.log("— transcript view");
  await sidebarTab(cdp, "Chat");
  await clickText(cdp, SESSION_NAME, 2500);
  const seen = await waitFor<{
    bubble: boolean;
    order: boolean;
    arrow: boolean;
    escaped: boolean;
  }>(
    cdp,
    `(() => {
      const root = [...document.querySelectorAll(".chat-transcript")]
        .find((r) => r.getBoundingClientRect().height > 0);
      if (!root || !root.innerText.includes("Files are back")) return null;
      const t = root.innerText;
      const rows = [...root.querySelectorAll("[data-msg-row]")];
      const row = rows.find((r) => r.innerText.includes("btw so files"));
      return {
        bubble: !!row && row.getBoundingClientRect().right > root.getBoundingClientRect().left + root.clientWidth / 2,
        order: t.indexOf("restore the files work") < t.indexOf("btw so files") && t.indexOf("btw so files") < t.indexOf("Files are back"),
        arrow: t.includes("main -> main"),
        escaped: t.includes("&gt;"),
      };
    })()`,
  );
  await sleep(1000);
  await shot(cdp, "midturn-transcript");
  check(
    "mid-turn message shows in the transcript",
    seen != null && seen.order,
    seen,
  );
  check("mid-turn message sits on the user side", seen?.bubble === true, seen);
  check(
    "bash output decodes -&gt; to ->",
    seen?.arrow === true && seen.escaped === false,
    seen,
  );

  const card = await cdp.evaluate<{
    gap: number;
    seam: boolean;
    clamped: boolean;
    showAll: { x: number; y: number } | null;
  } | null>(`(() => {
    const row = (u) => document.querySelector('[data-msg-row="' + u + '"]');
    const cmd = row("${"00000000-0000-4000-9000-000000000006"}");
    const out = row("${"00000000-0000-4000-9000-000000000007"}");
    const longOut = row("${"00000000-0000-4000-9000-000000000009"}");
    if (!cmd || !out || !longOut) return null;
    const box = (r) => r.querySelector("[data-part-root] > div");
    const a = box(cmd).getBoundingClientRect(), b = box(out).getBoundingClientRect();
    const btn = [...longOut.querySelectorAll("button")].find((e) => e.innerText.includes("Show all"));
    btn?.scrollIntoView({ block: "center" });
    const r = btn?.getBoundingClientRect();
    return {
      gap: Math.round(b.top - a.bottom),
      seam: getComputedStyle(box(cmd)).borderBottomWidth === "0px",
      clamped: [...longOut.querySelectorAll("div")].some((d) => d.style.maxHeight && d.scrollHeight > d.clientHeight + 1),
      showAll: r ? { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) } : null,
    };
  })()`);
  await shot(cdp, "bash-card-clamped");
  check(
    "command and its output join into one card",
    card?.gap === 0 && card.seam,
    card,
  );
  check(
    "long output is clamped behind Show all",
    card?.clamped === true && card.showAll != null,
    card,
  );
  if (card?.showAll) {
    await cdp.click(card.showAll.x, card.showAll.y);
    await sleep(600);
    const open = await cdp.evaluate<boolean>(
      `(() => { const r = document.querySelector('[data-msg-row="00000000-0000-4000-9000-000000000009"]'); return ![...r.querySelectorAll("div")].some((d) => d.style.maxHeight) && ![...r.querySelectorAll("button")].some((b) => b.innerText.includes("Show all")); })()`,
    );
    await shot(cdp, "bash-card-expanded");
    check("Show all reveals the whole output", open === true);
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
