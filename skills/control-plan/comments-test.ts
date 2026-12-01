#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for comment scoping: a chat comment belongs to its chat, a
 * diff comment to the whole worktree, and both survive a full quit & relaunch.
 *
 *   pnpm -C skills/control-plan exec tsx comments-test.ts
 *
 * Builds its own HOME, so it never touches real chats or comments.
 */

import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, sleep, MOD, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import {
  chatSession,
  repoWithDiff,
  workspace,
  writeProjects,
  FIXTURE_SESSION_ID,
  FIXTURE_SESSION_ID_2,
} from "./src/fixture.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9337;
const DIR = "/tmp/plan-comments-fixture";
const keep = process.argv.includes("--keep");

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

async function connectWhenReady(): Promise<Session> {
  for (let i = 0; i < 60; i++) {
    const cdp = await connect(PORT).catch(() => null);
    if (cdp) return cdp;
    await sleep(1000);
  }
  throw new Error("no Plan window appeared on CDP");
}

async function waitForText(cdp: Session, text: string, ms = 45_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const seen = await cdp.evaluate<boolean>(`(() => {
      const want = ${JSON.stringify(text.toLowerCase())};
      return [...document.querySelectorAll("button,[role=button],[role=tab]")]
        .some((e) => (e.innerText || "").toLowerCase().includes(want));
    })()`);
    if (seen) return true;
    await sleep(500);
  }
  return false;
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

const mouse = (cdp: Session, type: string, x: number, y: number) =>
  cdp.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: "left",
    buttons: type === "mouseReleased" ? 0 : 1,
    clickCount: 1,
  });

/**
 * A real press-drag-release over the first `chars` characters of the first
 * long visible text node under `rootSelector` — the gesture that opens the
 * comment popover. Returns the dragged text, or "" if nothing was found.
 */
async function dragSelect(cdp: Session, rootSelector: string, chars = 24) {
  const pts = await cdp.evaluate<{
    x0: number;
    y: number;
    x1: number;
    text: string;
  } | null>(`(() => {
    const roots = [...document.querySelectorAll(${JSON.stringify(rootSelector)})]
      .filter((r) => r.getBoundingClientRect().height > 0);
    for (const root of roots) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (n.textContent.trim().length < ${chars} + 4) continue;
        if (n.parentElement.closest("[data-anno-skip]")) continue;
        const at = (i) => { const r = document.createRange();
          r.setStart(n, i); r.setEnd(n, i + 1); return r.getBoundingClientRect(); };
        const a = at(0), b = at(${chars} - 1);
        if (a.height === 0 || a.top < 80 || a.bottom > innerHeight - 160) continue;
        if (Math.abs(a.top - b.top) > 2) continue;
        return { x0: a.left + 1, y: a.top + a.height / 2, x1: b.right - 1,
                 text: n.textContent.slice(0, ${chars}) };
      }
    }
    return null;
  })()`);
  if (!pts) return "";
  await cdp.evaluate(`getSelection().removeAllRanges()`);
  await mouse(cdp, "mousePressed", pts.x0, pts.y);
  for (let k = 1; k <= 6; k++) {
    await mouse(cdp, "mouseMoved", pts.x0 + ((pts.x1 - pts.x0) * k) / 6, pts.y);
  }
  await mouse(cdp, "mouseReleased", pts.x1, pts.y);
  await sleep(600);
  return pts.text;
}

/** Type into the open "Add comment" popover and submit it with ⌘↵. */
async function submitComment(cdp: Session, text: string) {
  const open = await cdp.evaluate<boolean>(
    `!!document.querySelector('[role=dialog][aria-label="Add comment"]')`,
  );
  if (!open) return false;
  await cdp.evaluate(`(() => {
    const d = document.querySelector('[role=dialog][aria-label="Add comment"]');
    const ed = d.querySelector('[contenteditable=true], textarea');
    ed.focus();
  })()`);
  await sleep(200);
  await cdp.type(text);
  await sleep(200);
  await cdp.keyEvent(
    "rawKeyDown",
    { key: "Enter", code: "Enter", vk: 13 },
    MOD.meta,
  );
  await cdp.keyEvent(
    "keyUp",
    { key: "Enter", code: "Enter", vk: 13 },
    MOD.meta,
  );
  await sleep(600);
  return cdp.evaluate<boolean>(
    `!document.querySelector('[role=dialog][aria-label="Add comment"]')`,
  );
}

/** Everything the chip's list shows (count, groups, excerpts, comments), or
 *  [] when no chip is rendered. */
async function chipComments(cdp: Session): Promise<string[]> {
  const opened = await cdp.evaluate<boolean>(`(() => {
    const b = [...document.querySelectorAll("button")]
      .find((b) => b.title === "Show the comments" && b.getBoundingClientRect().height > 0);
    if (!b) return false;
    b.click();
    return true;
  })()`);
  if (!opened) return [];
  await sleep(400);
  const text = await cdp.evaluate<string>(`(() => {
    const b = [...document.querySelectorAll("button")]
      .find((b) => b.title === "Unpin the list" && b.getBoundingClientRect().height > 0);
    const t = b?.parentElement?.innerText ?? "";
    b?.click();
    return t;
  })()`);
  await sleep(300);
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Comment highlights painted inside the visible chat pane. */
const paintedInVisibleChat = (cdp: Session) =>
  cdp.evaluate<number>(`(() => {
    const h = CSS.highlights.get("chat-annotation");
    if (!h) return 0;
    const panes = [...document.querySelectorAll(".chat-transcript")]
      .filter((p) => p.getBoundingClientRect().height > 0 &&
                     getComputedStyle(p.closest("[class*=absolute]") ?? p).contentVisibility !== "hidden");
    let n = 0;
    for (const r of h) if (panes.some((p) => p.contains(r.startContainer))) n++;
    return n;
  })()`);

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

const openChat = async (cdp: Session, name: string) => {
  await sidebarTab(cdp, "Chat");
  await clickText(cdp, name, 2500);
};

async function main() {
  const ws = await workspace(DIR);
  await chatSession(ws, 60, { sessionId: FIXTURE_SESSION_ID });
  await chatSession(ws, 60, { sessionId: FIXTURE_SESSION_ID_2, seed: 7 });
  await repoWithDiff(ws, { lines: 200, changed: 4 });
  await writeProjects(ws, {
    [FIXTURE_SESSION_ID]: "Fixture Chat A",
    [FIXTURE_SESSION_ID_2]: "Fixture Chat B",
  });
  await stop(PORT).catch(() => undefined);
  await sweep();

  console.log("launching…");
  await launch({
    port: PORT,
    repo: REPO,
    mode: "preview",
    build: true,
    home: ws.home,
    userDataDir: join(DIR, "user-data"),
  });
  let cdp = await connectWhenReady();
  if ((await cdp.guard()).build !== "preview")
    throw new Error("not the built renderer");
  if (!(await waitForText(cdp, "Fixture Chat A")))
    throw new Error("fixture never rendered");

  try {
    // ── comment in chat A ──────────────────────────────────────────────
    await openChat(cdp, "Fixture Chat A");
    const pickedA = await dragSelect(cdp, ".chat-transcript [data-msg-row]");
    check("dragged over chat A text", pickedA.length > 10, pickedA);
    check("comment saved in chat A", await submitComment(cdp, "NOTE-IN-A"));
    let chip = await chipComments(cdp);
    check(
      "chat A's chip lists its comment",
      chip.join(" ").includes("NOTE-IN-A"),
      chip,
    );
    check("chat A paints its comment", (await paintedInVisibleChat(cdp)) > 0);

    // ── diff comment: shared ───────────────────────────────────────────
    await sidebarTab(cdp, "Diffs");
    await clickText(cdp, "large.ts", 3000);
    const pickedDiff = await dragSelect(cdp, ".content-card [data-dline]", 16);
    check("dragged over diff text", pickedDiff.length > 8, pickedDiff);
    check("diff comment saved", await submitComment(cdp, "NOTE-ON-DIFF"));

    // ── chat B: sees the diff comment, not chat A's ────────────────────
    await openChat(cdp, "Fixture Chat B");
    chip = await chipComments(cdp);
    const textB = chip.join(" ");
    check(
      "chat B lists the diff comment",
      textB.includes("NOTE-ON-DIFF"),
      chip,
    );
    check(
      "chat B does NOT list chat A's comment",
      !textB.includes("NOTE-IN-A"),
      chip,
    );
    check(
      "chat B paints no chat comments",
      (await paintedInVisibleChat(cdp)) === 0,
    );

    const pickedB = await dragSelect(cdp, ".chat-transcript [data-msg-row]");
    check("dragged over chat B text", pickedB.length > 10, pickedB);
    check("comment saved in chat B", await submitComment(cdp, "NOTE-IN-B"));

    // ── back to A: its own + shared, not B's ───────────────────────────
    await openChat(cdp, "Fixture Chat A");
    chip = await chipComments(cdp);
    const textA = chip.join(" ");
    check(
      "chat A lists its own + diff, not B's",
      textA.includes("NOTE-IN-A") &&
        textA.includes("NOTE-ON-DIFF") &&
        !textA.includes("NOTE-IN-B"),
      chip,
    );

    // ── full quit & relaunch ───────────────────────────────────────────
    const stored = await cdp.evaluate<string[]>(
      `Object.keys(localStorage).filter((k) => k.startsWith("plan.annotations."))`,
    );
    check(
      "comments are in localStorage before quit",
      stored.length === 1,
      stored,
    );
    // A real quit (⌘Q path), so Chromium flushes storage the way a user's quit does.
    void cdp.send("Browser.close", {}).catch(() => undefined);
    await sleep(500);
    cdp.close();
    for (let i = 0; i < 30; i++) {
      if (!(await fetch(`http://127.0.0.1:${PORT}/json`).catch(() => null)))
        break;
      await sleep(500);
    }
    await stop(PORT).catch(() => undefined);
    await sweep();
    await sleep(2000);
    console.log("relaunching…");
    await launch({
      port: PORT,
      repo: REPO,
      mode: "preview",
      home: ws.home,
      userDataDir: join(DIR, "user-data"),
    });
    cdp = await connectWhenReady();
    await waitForText(cdp, "Fixture Chat A");
    const restored = await cdp.evaluate<string>(
      `Object.entries(localStorage).filter(([k]) => k.startsWith("plan.annotations.")).map(([, v]) => v).join("")`,
    );
    check(
      "comments are back in localStorage after relaunch",
      restored.includes("NOTE-IN-A") &&
        restored.includes("NOTE-IN-B") &&
        restored.includes("NOTE-ON-DIFF"),
      restored.slice(0, 120),
    );

    await openChat(cdp, "Fixture Chat A");
    chip = await chipComments(cdp);
    const relA = chip.join(" ");
    check(
      "after relaunch, chat A still has its own + diff, not B's",
      relA.includes("NOTE-IN-A") &&
        relA.includes("NOTE-ON-DIFF") &&
        !relA.includes("NOTE-IN-B"),
      chip,
    );
    check(
      "after relaunch, chat A still paints its comment",
      (await paintedInVisibleChat(cdp)) > 0,
    );

    await openChat(cdp, "Fixture Chat B");
    chip = await chipComments(cdp);
    const relB = chip.join(" ");
    check(
      "after relaunch, chat B still has its own + diff, not A's",
      relB.includes("NOTE-IN-B") &&
        relB.includes("NOTE-ON-DIFF") &&
        !relB.includes("NOTE-IN-A"),
      chip,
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
