#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for "looping animations become a still frame while the window
 * isn't focused": a working icon, a shimmering label, a pulsing bar and a
 * bouncing dot run while the window has focus; on blur the icon rests on four
 * lit cells, the label is plain text, and the renderer and GPU processes stop
 * burning CPU on them.
 *
 *   pnpm -C skills/control-plan exec tsx idle-motion-test.ts [--no-build] [--shots dir]
 *
 * Builds its own HOME, so it never touches real chats.
 */

import { execFile, execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { workspace, writeProjects } from "./src/fixture.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9355;
const DIR = "/tmp/plan-idle-motion-fixture";
const PHASE_MS = 10_000;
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
  await writeFile(
    join(SHOTS, `${name}.png`),
    Buffer.from(res.result.data, "base64"),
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

const MOUNT_LOOPING = `(() => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 56 56");
  svg.setAttribute("class", "compile-icon");
  svg.style.cssText = "position:fixed;top:260px;left:500px;width:14px;height:14px;z-index:99999;color:var(--text-secondary)";
  const cells = (cell) => [10, 28, 46].map((y, row) =>
    [10, 28, 46].map((x, col) => cell(x, y, row, col)).join("")).join("");
  svg.innerHTML =
    cells((x, y) => '<circle class="bg" cx="' + x + '" cy="' + y + '" r="4"/>') +
    cells((x, y, row, col) =>
      '<circle class="lit' + (row === 2 || (row === 1 && col === 0) ? " rest" : "") +
      '" cx="' + x + '" cy="' + y + '" r="5"/>');
  const dots = document.createElement("span");
  dots.className = "animate-bounce bg-emerald-500";
  dots.style.cssText = "position:fixed;top:340px;left:500px;z-index:99999;width:6px;height:6px;border-radius:50%";
  document.body.append(dots);
  const label = document.createElement("span");
  label.className = "text-shimmer bg-size-[200%_auto] bg-clip-text text-transparent animate-[shimmer_4s_infinite_linear]";
  label.style.cssText = "position:fixed;top:200px;left:500px;z-index:99999;background-image:linear-gradient(to right, var(--text-tertiary) 30%, var(--text) 50%, var(--text-tertiary) 70%)";
  label.textContent = "Read src/main/terminal/terminal.ts";
  const dot = document.createElement("span");
  dot.className = "animate-pulse bg-emerald-500";
  dot.style.cssText = "position:fixed;top:300px;left:500px;z-index:99999;width:6px;height:6px;border-radius:50%";
  document.body.append(svg, label, dot);
  return document.getAnimations().length;
})()`;

const running = (cdp: Session) =>
  cdp.evaluate<number>(
    `document.getAnimations().filter((a) => a.playState === "running").length`,
  );

const STILL_FRAME = `(() => {
  const lit = [...document.querySelectorAll(".compile-icon .lit")]
    .filter((c) => getComputedStyle(c).opacity === "1").length;
  const label = getComputedStyle(document.querySelector(".text-shimmer"));
  return { lit, labelHasColor: label.color !== "rgba(0, 0, 0, 0)" };
})()`;

function processIds(): { renderer: string; gpu: string } {
  const pgrep = (args: string[]) =>
    execFileSync("pgrep", args).toString().trim().split("\n");
  const [main] = pgrep(["-f", `Electron . --remote-debugging-port=${PORT}`]);
  const ofType = (type: string) => {
    const pid = pgrep(["-P", main]).find((p) =>
      execFileSync("ps", ["-o", "command=", "-p", p])
        .toString()
        .includes(`--type=${type}`),
    );
    if (!pid) throw new Error(`no ${type} process`);
    return pid;
  };
  return { renderer: ofType("renderer"), gpu: ofType("gpu-process") };
}

function cpuSeconds(pid: string): number {
  const t = execFileSync("ps", ["-o", "cputime=", "-p", pid])
    .toString()
    .trim()
    .split(/[:.]/)
    .map(Number);
  return t.length === 3
    ? t[0] * 60 + t[1] + t[2] / 100
    : t[0] * 3600 + t[1] * 60 + t[2] + t[3] / 100;
}

async function cpuPercent(pids: string[]): Promise<number> {
  const before = pids.map(cpuSeconds);
  await sleep(PHASE_MS);
  const used = pids.reduce((s, p, i) => s + cpuSeconds(p) - before[i], 0);
  return (used / (PHASE_MS / 1000)) * 100;
}

async function main() {
  const ws = await workspace(DIR);
  await writeProjects(ws);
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
    await sleep(3000);
    const pids = Object.values(processIds());
    await cdp.evaluate(MOUNT_LOOPING);

    await cdp.evaluate(`window.dispatchEvent(new Event("focus")), 0`);
    check("focused: animations run", (await running(cdp)) >= 12);
    await shot(cdp, "focused");
    const focused = await cpuPercent(pids);

    await cdp.evaluate(`window.dispatchEvent(new Event("blur")), 0`);
    check("unfocused: nothing animates", (await running(cdp)) === 0);
    const still = await cdp.evaluate<{
      lit: number;
      labelHasColor: boolean;
    }>(STILL_FRAME);
    check(
      "unfocused: icon rests on 4 lit cells, label is plain text",
      still.lit === 4 && still.labelHasColor,
      still,
    );
    await shot(cdp, "unfocused");
    const unfocused = await cpuPercent(pids);
    check("unfocused: renderer + GPU under 2% CPU", unfocused < 2, {
      focused: +focused.toFixed(1),
      unfocused: +unfocused.toFixed(1),
    });

    await cdp.evaluate(`window.dispatchEvent(new Event("focus")), 0`);
    check("refocused: animations run again", (await running(cdp)) >= 12);
  } finally {
    cdp.close();
    await stop(PORT).catch(() => undefined);
    await sweep();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
}

await main();
