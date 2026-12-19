#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for Ctrl+Tab across every open tab (Settings → "Ctrl+Tab across all projects").
 *
 *   pnpm -C skills/control-plan exec tsx open-tab-switcher-test.ts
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
const FILE = "notes.md";
const FILE_TEXT = "open tab switcher fixture file";

const overlay = (cdp: Session) =>
  cdp.evaluate<{ title: string; rows: string[] } | null>(`(() => {
    const titles = ["Open tabs", "Tabs & chats"];
    const head = [...document.querySelectorAll("div")].find(
      (d) => d.children.length === 0 && titles.includes(d.textContent),
    );
    if (!head) return null;
    const rows = [...head.parentElement.querySelectorAll("span.truncate")]
      .map((s) => s.textContent);
    return { title: head.textContent, rows };
  })()`);

interface Row {
  project: string;
  label: string;
}

/** Overlay rows are flat [label, sub] pairs; sub starts with the project name. */
function rowAt(held: { rows: string[] } | null, index: number): Row | null {
  const label = held?.rows[index * 2];
  const sub = held?.rows[index * 2 + 1];
  return label && sub ? { label, project: sub.split(" · ")[0] } : null;
}

const sameRow = (a: Row | null, b: Row) =>
  a?.label === b.label && a.project === b.project;

const currentProject = (cdp: Session, cwds: string[]) =>
  cdp.evaluate<string | null>(`(() => {
    const cwds = ${JSON.stringify(cwds)};
    const hit = [...document.querySelectorAll("span, div")].find(
      (e) => e.children.length === 0 && cwds.includes(e.textContent.trim()) && e.checkVisibility(),
    );
    return hit ? hit.textContent.trim() : null;
  })()`);

const activeTabOf = (cdp: Session, encoded: string) =>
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
  const ws = await workspace(join(tmpdir(), "plan-open-tab-switcher-fixture"));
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
  const beta = projects[1];
  await writeFile(join(beta.cwd, FILE), `${FILE_TEXT}\n`);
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
          ...(p === beta
            ? [{ id: `file:${FILE}`, kind: "file", path: FILE }]
            : []),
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
    const opened = await current();
    await sleep(1500);

    const tabIdOf = (row: Row) => {
      if (row.label === "Scratchpad") return "scratch";
      if (row.label === FILE) return `file:${FILE}`;
      return `chat:${sessionIdOf(NAMES.indexOf(row.project))}`;
    };
    const landedOn = async (row: Row | null) => {
      const project = projects.find((p) => p.name === row?.project);
      return (
        !!row &&
        !!project &&
        (await current()) === project.cwd &&
        (await activeTabOf(session, project.encoded)) === tabIdOf(row)
      );
    };

    const onScreen = projects.find((p) => p.cwd === opened)?.name ?? "";
    const g1 = await gesture(session);
    check(
      "setting on: Ctrl+Tab opens the Open tabs switcher",
      g1.held?.title === "Open tabs",
      g1.held,
    );
    check(
      "it lists the open chat of every project, with real titles",
      NAMES.every((n) => g1.held?.rows.includes(titleOf(n))),
      g1.held?.rows,
    );
    check(
      "it lists every project's non-chat tabs too",
      g1.held?.rows.filter((r) => r === "Scratchpad").length === NAMES.length &&
        g1.held?.rows.includes(FILE),
      g1.held?.rows,
    );
    check(
      "a file row names its project and path",
      g1.held?.rows.includes(`beta · ${FILE}`) === true,
      g1.held?.rows,
    );
    check("it closes on Ctrl release", g1.afterRelease === null);
    const start1 = { project: onScreen, label: titleOf(onScreen) };
    check(
      "the first row is the tab on screen",
      sameRow(rowAt(g1.held, 0), start1),
      g1.held?.rows,
    );
    const first = rowAt(g1.held, 1);
    check("one tap lands on the second row", await landedOn(first), first);

    const g2 = await gesture(session);
    check(
      "one more Ctrl+Tab returns to the previous tab",
      await landedOn(start1),
      g2.held?.rows,
    );

    const g3 = await gesture(session, 2);
    const third = rowAt(g3.held, 2);
    check("two taps land on the third row", await landedOn(third), third);

    const g4 = await gesture(session, 1, true);
    const last = rowAt(g4.held, (g4.held?.rows.length ?? 0) / 2 - 1);
    check(
      "Ctrl+Shift+Tab steps backward to the last row",
      await landedOn(last),
      { last, held: g4.held?.rows },
    );

    await session.keyEvent("rawKeyDown", CTRL, MOD.ctrl);
    await session.keyEvent("rawKeyDown", TAB, MOD.ctrl);
    await session.keyEvent("keyUp", TAB, MOD.ctrl);
    await sleep(400);
    await shot(session, "open-tabs-switcher");
    const clicked = await session.evaluate<boolean>(`(() => {
      const label = [...document.querySelectorAll("span.truncate")].find(
        (s) => s.textContent === ${JSON.stringify(FILE)},
      );
      const row = label?.closest(".cursor-pointer");
      if (!row) return false;
      row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      return true;
    })()`);
    await session.keyEvent("keyUp", CTRL, 0);
    await sleep(800);
    check("clicking the file row commits it", clicked);
    check(
      "…landing in the file's project with the file tab active",
      (await current()) === beta.cwd &&
        (await activeTabOf(session, beta.encoded)) === `file:${FILE}`,
      { now: await current() },
    );
    check(
      "…and the file is on screen",
      await session.evaluate<boolean>(
        `document.body.innerText.includes(${JSON.stringify(FILE_TEXT)})`,
      ),
    );
    await shot(session, "file-tab-after-commit");

    if (SHOTS) {
      await session.key(",", { meta: true });
      await sleep(600);
      await shot(session, "settings-toggle");
      await session.key("Escape");
      await sleep(400);
    }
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
