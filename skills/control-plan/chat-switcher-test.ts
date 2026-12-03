#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for Ctrl+Tab across chats (Settings → "Ctrl+Tab switches chats").
 *
 *   pnpm -C skills/control-plan exec tsx chat-switcher-test.ts
 */

import { mkdir, writeFile } from "node:fs/promises";
import { argv } from "node:process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, sleep, MOD, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { chatSession, encodeCwd, workspace } from "./src/fixture.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 9338;

const CTRL = { key: "Control", code: "ControlLeft", vk: 17 };
const SHIFT = { key: "Shift", code: "ShiftLeft", vk: 16 };
const TAB = { key: "Tab", code: "Tab", vk: 9 };

let failures = 0;
function check(name: string, pass: boolean, detail: unknown = "") {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`,
  );
}

const NAMES = ["alpha", "beta", "gamma"];
const sessionIdOf = (i: number) =>
  `00000000-0000-4000-8000-00000000010${i + 1}`;
const titleOf = (name: string) => `${name} chat`;

const overlay = (cdp: Session) =>
  cdp.evaluate<{ title: string; rows: string[] } | null>(`(() => {
    const titles = ["Chats", "Tabs & chats"];
    const head = [...document.querySelectorAll("div")].find(
      (d) => d.children.length === 0 && titles.includes(d.textContent),
    );
    if (!head) return null;
    const rows = [...head.parentElement.querySelectorAll("span.truncate")]
      .map((s) => s.textContent);
    return { title: head.textContent, rows };
  })()`);

const currentProject = (cdp: Session, cwds: string[]) =>
  cdp.evaluate<string | null>(`(() => {
    const cwds = ${JSON.stringify(cwds)};
    const hit = [...document.querySelectorAll("span, div")].find(
      (e) => e.children.length === 0 && cwds.includes(e.textContent.trim()) && e.checkVisibility(),
    );
    return hit ? hit.textContent.trim() : null;
  })()`);

const activeChatOf = (cdp: Session, encoded: string) =>
  cdp.evaluate<string | null>(`(() => {
    const raw = localStorage.getItem(${JSON.stringify(`plan.tabs.${encoded}`)});
    return raw ? JSON.parse(raw).activeId : null;
  })()`);

async function gesture(cdp: Session, taps = 1, back = false) {
  const mods = MOD.ctrl | (back ? MOD.shift : 0);
  await cdp.keyEvent("rawKeyDown", CTRL, MOD.ctrl);
  if (back) await cdp.keyEvent("rawKeyDown", SHIFT, mods);
  await sleep(60);
  for (let i = 0; i < taps; i++) {
    await cdp.keyEvent("rawKeyDown", TAB, mods);
    await cdp.keyEvent("keyUp", TAB, mods);
    await sleep(150);
  }
  const held = await overlay(cdp);
  await cdp.keyEvent("keyUp", CTRL, back ? MOD.shift : 0);
  if (back) await cdp.keyEvent("keyUp", SHIFT, 0);
  await sleep(800);
  return { held, afterRelease: await overlay(cdp) };
}

const SHOTS = argv.includes("--shots")
  ? argv[argv.indexOf("--shots") + 1]
  : null;

async function shot(cdp: Session, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  const res = await cdp.send("Page.captureScreenshot", { format: "png" });
  await writeFile(
    join(SHOTS, `${name}.png`),
    Buffer.from(res.result.data, "base64"),
  );
}

async function main() {
  const ws = await workspace(join(tmpdir(), "plan-chat-switcher-fixture"));
  const projects = NAMES.map((n) => {
    const cwd = join(ws.dir, n);
    return {
      name: n,
      cwd,
      encoded: encodeCwd(cwd),
      home: ws.home,
      dir: ws.dir,
    };
  });
  const sessionNames: Record<string, string> = {};
  for (const [i, p] of projects.entries()) {
    await mkdir(p.cwd, { recursive: true });
    await mkdir(join(ws.home, ".claude", "projects", p.encoded), {
      recursive: true,
    });
    await chatSession(p, 6, { sessionId: sessionIdOf(i), seed: i });
    sessionNames[sessionIdOf(i)] = titleOf(p.name);
  }
  await writeFile(
    join(ws.home, ".plan", "projects.json"),
    JSON.stringify({
      manualCwds: projects.map((p) => p.cwd),
      archivedEncoded: [],
      archivedSessions: [],
      sessionNames,
    }),
  );

  await launch({
    port: PORT,
    repo: REPO,
    mode: "dev",
    home: ws.home,
    userDataDir: join(ws.dir, "userData"),
  });
  let cdp: Session | undefined;
  for (let i = 0; i < 60 && !cdp; i++) {
    await sleep(500);
    cdp = await connect(PORT).catch(() => undefined);
  }
  if (!cdp) throw new Error(`no Plan window on ${PORT} after 30s`);
  const session = cdp;
  const cwds = projects.map((p) => p.cwd);
  const current = () => currentProject(session, cwds);
  const encodedOf = (cwd: string | null) =>
    projects.find((p) => p.cwd === cwd)?.encoded ?? "";
  try {
    const seed = projects.map((p, i) => [
      `plan.tabs.${p.encoded}`,
      JSON.stringify({
        tabs: [
          {
            id: `chat:${sessionIdOf(i)}`,
            kind: "chat",
            sessionId: sessionIdOf(i),
          },
          { id: "scratch", kind: "scratch" },
        ],
        activeId: `chat:${sessionIdOf(i)}`,
      }),
    ]);
    await session.evaluate(`(() => {
      for (const [k, v] of ${JSON.stringify(seed)}) localStorage.setItem(k, v);
      localStorage.setItem("plan.showChats", "true");
      localStorage.setItem("plan.ctrlTabAcrossChats", "false");
    })()`);
    await session.send("Page.reload", {});
    let start: string | null = null;
    for (let i = 0; i < 60 && !start; i++) {
      await sleep(500);
      start = await current();
    }
    check("the app opens on a project", start !== null, { start });

    const off = await gesture(session);
    check(
      "setting off: Ctrl+Tab keeps the per-worktree tab switcher",
      off.held?.title === "Tabs & chats",
      off.held,
    );
    check(
      "setting off: stays in the same project",
      (await current()) === start,
    );

    await session.evaluate(`(() => {
      for (const [k, v] of ${JSON.stringify(seed)}) localStorage.setItem(k, v);
      localStorage.setItem("plan.ctrlTabAcrossChats", "true");
    })()`);
    await session.send("Page.reload", {});
    await sleep(4000);
    const a = await current();
    await sleep(1500);

    const g1 = await gesture(session);
    check(
      "setting on: Ctrl+Tab opens the Chats switcher",
      g1.held?.title === "Chats",
      g1.held,
    );
    check(
      "it lists the open chat of every project, with real titles",
      NAMES.every((n) => g1.held?.rows.includes(titleOf(n))),
      g1.held?.rows,
    );
    check("it leaves out non-chat tabs", !g1.held?.rows.includes("Scratchpad"));
    check("it closes on Ctrl release", g1.afterRelease === null);
    const b = await current();
    check("release lands in another project", b !== null && b !== a, { a, b });
    const bIdx = projects.findIndex((p) => p.cwd === b);
    check(
      "…on that project's chat",
      (await activeChatOf(session, encodedOf(b))) ===
        `chat:${sessionIdOf(bIdx)}`,
    );

    const g3 = await gesture(session);
    const back = await current();
    check(
      "one more Ctrl+Tab returns to the previous chat's project",
      back === a,
      {
        back,
        rows: g3.held?.rows,
      },
    );

    const g4 = await gesture(session, 1, true);
    const c = await current();
    check(
      "Ctrl+Shift+Tab steps backward to the third project",
      c !== a && c !== b && c !== null,
      { a, b, c, rows: g4.held?.rows },
    );

    await session.evaluate(`(() => {
      const k = ${JSON.stringify(`plan.tabs.${encodedOf(c)}`)};
      const s = JSON.parse(localStorage.getItem(k));
      localStorage.setItem(k, JSON.stringify({ ...s, activeId: "scratch" }));
    })()`);
    await session.send("Page.reload", {});
    await sleep(4000);
    const fromScratch = await current();
    if (SHOTS) {
      await session.keyEvent("rawKeyDown", CTRL, MOD.ctrl);
      await session.keyEvent("rawKeyDown", TAB, MOD.ctrl);
      await session.keyEvent("keyUp", TAB, MOD.ctrl);
      await sleep(400);
      await shot(session, "chats-switcher-open");
      await session.keyEvent(
        "rawKeyDown",
        { key: "Escape", code: "Escape", vk: 27 },
        MOD.ctrl,
      );
      await session.keyEvent("keyUp", CTRL, 0);
      await sleep(400);
      await session.key(",", { meta: true });
      await sleep(600);
      await shot(session, "settings-toggle");
      await session.key("Escape");
      await sleep(400);
    }
    const g2 = await gesture(session);
    const landed = await current();
    check(
      "from a non-chat tab, Ctrl+Tab lands on a chat",
      g2.held?.title === "Chats" && landed !== null,
      { fromScratch, landed, rows: g2.held?.rows },
    );
    check(
      "…and that chat is the active tab there",
      (await activeChatOf(session, encodedOf(landed)))?.startsWith("chat:") ===
        true,
    );
  } finally {
    session.close();
    await stop(PORT).catch(() => undefined);
  }

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  await stop(PORT).catch(() => undefined);
  process.exit(1);
});
