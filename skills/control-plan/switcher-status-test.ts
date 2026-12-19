#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for the status dots in the Ctrl+` and Ctrl+Tab switchers.
 *
 *   pnpm -C skills/control-plan exec tsx switcher-status-test.ts [--shots <dir>]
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
const PORT = 9339;

const CTRL = { key: "Control", code: "ControlLeft", vk: 17 };
const TAB = { key: "Tab", code: "Tab", vk: 9 };
const BACKQUOTE = { key: "`", code: "Backquote", vk: 192 };
const ESCAPE = { key: "Escape", code: "Escape", vk: 27 };
const REPLIED = "Claude replied — needs you";

let failures = 0;
function check(name: string, pass: boolean, detail: unknown = "") {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`,
  );
}

const NAMES = ["alpha", "beta", "gamma"];
const sessionIdOf = (i: number) =>
  `00000000-0000-4000-8000-00000000020${i + 1}`;
const SECOND_ID = "00000000-0000-4000-8000-000000000209";
const titleOf = (name: string) => `${name} chat`;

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

/** Each overlay row's first label, and whether the row shows a replied dot. */
const overlayRows = (cdp: Session, title: string) =>
  cdp.evaluate<{ label: string; replied: boolean }[] | null>(`(() => {
    const head = [...document.querySelectorAll("div")].find(
      (d) => d.children.length === 0 && d.textContent === ${JSON.stringify(title)},
    );
    if (!head) return null;
    return [...head.parentElement.querySelectorAll(".cursor-pointer")].map((r) => ({
      label: r.querySelector("span.truncate")?.textContent ?? "",
      replied: !!r.querySelector('[aria-label=${JSON.stringify(REPLIED)}]'),
    }));
  })()`);

async function openAndRead(
  cdp: Session,
  trigger: typeof TAB,
  title: string,
  shotName: string,
) {
  await cdp.keyEvent("rawKeyDown", CTRL, MOD.ctrl);
  await sleep(60);
  await cdp.keyEvent("rawKeyDown", trigger, MOD.ctrl);
  await cdp.keyEvent("keyUp", trigger, MOD.ctrl);
  await sleep(500);
  const rows = await overlayRows(cdp, title);
  await shot(cdp, shotName);
  await cdp.keyEvent("rawKeyDown", ESCAPE, MOD.ctrl);
  await cdp.keyEvent("keyUp", ESCAPE, MOD.ctrl);
  await cdp.keyEvent("keyUp", CTRL, 0);
  await sleep(500);
  return rows;
}

const currentProject = (cdp: Session, cwds: string[]) =>
  cdp.evaluate<string | null>(`(() => {
    const cwds = ${JSON.stringify(cwds)};
    const hit = [...document.querySelectorAll("span, div")].find(
      (e) => e.children.length === 0 && cwds.includes(e.textContent.trim()) && e.checkVisibility(),
    );
    return hit ? hit.textContent.trim() : null;
  })()`);

async function main() {
  const ws = await workspace(join(tmpdir(), "plan-switcher-status-fixture"));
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
  await chatSession(projects[0], 4, { sessionId: SECOND_ID, seed: 9 });
  sessionNames[SECOND_ID] = "alpha second";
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
  try {
    const [alpha, beta] = projects;
    const chatTab = (sessionId: string) => ({
      id: `chat:${sessionId}`,
      kind: "chat",
      sessionId,
    });
    const tabs = projects.map((p, i) => [
      `plan.tabs.${p.encoded}`,
      JSON.stringify({
        tabs:
          p === alpha
            ? [chatTab(sessionIdOf(i)), chatTab(SECOND_ID)]
            : [chatTab(sessionIdOf(i))],
        activeId: `chat:${sessionIdOf(i)}`,
      }),
    ]);
    const unread = {
      [`chat:${alpha.encoded}:${SECOND_ID}`]: Date.now(),
      [`chat:${beta.encoded}:${sessionIdOf(1)}`]: Date.now(),
    };
    const seed = (everywhere: boolean) =>
      session.evaluate(`(() => {
        for (const [k, v] of ${JSON.stringify(tabs)}) localStorage.setItem(k, v);
        localStorage.setItem("plan.showChats", "true");
        localStorage.setItem("plan.ctrlTabAcrossChats", ${JSON.stringify(String(everywhere))});
        localStorage.setItem("plan.unreadSessions", ${JSON.stringify(JSON.stringify(unread))});
      })()`);
    const reloadOnto = async (cwd: string) => {
      await session.send("Page.reload", {});
      let at: string | null = null;
      for (let i = 0; i < 60 && !at; i++) {
        await sleep(500);
        at = await currentProject(session, cwds);
      }
      for (let i = 0; i < 4 && at !== cwd; i++) {
        await session.keyEvent("rawKeyDown", CTRL, MOD.ctrl);
        await session.keyEvent("rawKeyDown", BACKQUOTE, MOD.ctrl);
        await session.keyEvent("keyUp", BACKQUOTE, MOD.ctrl);
        await session.keyEvent("keyUp", CTRL, 0);
        await sleep(800);
        at = await currentProject(session, cwds);
      }
      await sleep(1500);
      return at;
    };

    await seed(false);
    check("lands on alpha", (await reloadOnto(alpha.cwd)) === alpha.cwd);
    await seed(false);
    await reloadOnto(alpha.cwd);

    const projectRows = await openAndRead(
      session,
      BACKQUOTE,
      "Switch to",
      "switch-to",
    );
    const dotOn = (rows: typeof projectRows, label: string) =>
      rows?.find((r) => r.label === label)?.replied;
    check(
      "Ctrl+`: alpha and beta rows show the green dot",
      dotOn(projectRows, "alpha") === true &&
        dotOn(projectRows, "beta") === true,
      projectRows,
    );
    check(
      "Ctrl+`: gamma row has no dot",
      dotOn(projectRows, "gamma") === false,
      projectRows,
    );

    const tabRows = await openAndRead(session, TAB, "Tabs & chats", "tabs");
    check(
      "Ctrl+Tab (tabs): the unread second chat shows the dot",
      dotOn(tabRows, "alpha second") === true,
      tabRows,
    );
    check(
      "Ctrl+Tab (tabs): the active chat has no dot",
      dotOn(tabRows, titleOf("alpha")) === false,
      tabRows,
    );

    await seed(true);
    await reloadOnto(alpha.cwd);
    const chatRows = await openAndRead(session, TAB, "Open tabs", "open-tabs");
    check(
      "Ctrl+Tab (all projects): alpha second and beta chat show the dot",
      dotOn(chatRows, "alpha second") === true &&
        dotOn(chatRows, titleOf("beta")) === true,
      chatRows,
    );
    check(
      "Ctrl+Tab (all projects): alpha and gamma chats have no dot",
      dotOn(chatRows, titleOf("alpha")) === false &&
        dotOn(chatRows, titleOf("gamma")) === false,
      chatRows,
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
