#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for markdown tables: columns sized by what their cells hold,
 * tables that hug, fill, outgrow or scroll their column, and widths that never
 * jump back while the window or the table itself is growing.
 *
 *   pnpm -C skills/control-plan exec tsx tables-test.ts [--no-build] [--shots dir]
 *
 * Builds its own HOME, so it never touches real chats.
 */

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { workspace, writeProjects, type Workspace } from "./src/fixture.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9356;
const DIR = "/tmp/plan-tables-fixture";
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

const table = (rows: string[][]): string =>
  [rows[0], rows[0].map(() => "---"), ...rows.slice(1)]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n");

const HUG = table([
  ["Env", "Status", "Uptime"],
  ["Staging", "Healthy", "99.98%"],
  ["Production", "Healthy", "99.99%"],
]);
const FILL = table([
  ["ID", "Check", "Status", "Latency", "Diff", "Notes"],
  [
    "`ses_8f2a`",
    "Auth token refresh",
    "Passed",
    "4.2 ms",
    "+142 / -31",
    "Verified across sleep and reconnect with zero dropped frames",
  ],
  [
    "`ses_7d04`",
    "Compact transcript pages",
    "Pending",
    "18.4 ms",
    "+6,635 / -69",
    "Keeps the scroll anchor pinned while older turns stream in",
  ],
]);
const WIDE_ROWS = [
  ["PR", "Title", "Flag", "Diff", "Notes"],
  ...Array.from({ length: 7 }, (_, i) => [
    `[mobile#${419 + i}](https://example.com/${i})`,
    "fix(ios): land a growing transcript row when more than a screen behind",
    "`compact-image-previews`",
    `+${1000 + i * 37} / -${58 + i}`,
    "Rebased onto #447; builds and static checks pass, **tests not re-run yet** (only its test file and a small doc edit remain)",
  ]),
];
const SCROLL = table([
  ["Stage", ...Array.from({ length: 14 }, (_, i) => `Metric ${i + 1}`)],
  ...["timeline_row", "markdown_table", "glyph_atlas"].map((name, r) => [
    `\`${name}\``,
    ...Array.from({ length: 14 }, (_, i) => `${(r + 1) * 11 + i}.42 ms`),
  ]),
]);
const LONG = table([
  ["Commit", "Time", "Notes"],
  ...Array.from({ length: 400 }, (_, i) => [
    // As many letters in each, but one is much wider.
    i === 222 ? "ddddddd" : `11111${10 + (i % 90)}`,
    `${20 + (i % 70)}.1 ms`,
    i === 311 ? "Outlier: ".repeat(30) : "Clean pass",
  ]),
]);

const CHINESE = table([
  ["功能", "状态", "说明", "影响", "备注"],
  ...["滚动", "搜索", "预览"].map((name) => [
    name,
    "完成",
    "读取会话时保持滚动位置不变直到新的内容到达",
    "切换标签页时不再重新计算整个会话的高度",
    "在较窄的窗口中仍然需要再检查一次显示效果",
  ]),
]);
const HASHES = table([
  ["Commit", "Message"],
  ...["84d83f0c1b2a39485766", "00aa11bb22cc33dd44ee"].map((sha) => [
    sha + sha,
    "chat: long chats no longer freeze on every new message, however long",
  ]),
]);

/** Cells the page fills in after the table is laid out. */
const LINKS = table([
  ["File", "Lines", "Notes"],
  ...["app", "shell", "window"].map((f) => [
    `[src/${f}.ts](${DIR}/repo/src/${f}.ts)`,
    "120",
    "Opens where the buttons beside the name say it does, after a moment",
  ]),
]);
const PICTURES = table([
  ["Before", "After"],
  [`![before](${DIR}/repo/before.svg)`, `![after](${DIR}/repo/after.svg)`],
]);

const CHATS = {
  "Tables Shapes": {
    id: "00000000-0000-4000-8000-0000000000c1",
    ask: `Mine:\n\n${table(WIDE_ROWS.slice(0, 2))}`,
    reply: [HUG, FILL, table(WIDE_ROWS), SCROLL, HASHES, CHINESE].join("\n\n"),
  },
  "Tables Late": {
    id: "00000000-0000-4000-8000-0000000000c4",
    ask: "Files and pictures?",
    reply: [LINKS, PICTURES].join("\n\n"),
  },
  "Tables Growing": {
    id: "00000000-0000-4000-8000-0000000000c2",
    ask: `List them:\n\n${HUG}`,
    reply: table(WIDE_ROWS.slice(0, 2)),
  },
  "Tables Long": {
    id: "00000000-0000-4000-8000-0000000000c3",
    ask: "All shards?",
    reply: LONG,
  },
};
type ChatName = keyof typeof CHATS;

async function writeChat(ws: Workspace, name: ChatName, reply: string) {
  const { id, ask } = CHATS[name];
  const row = (k: number, role: "user" | "assistant", text: string) =>
    JSON.stringify({
      type: role,
      uuid: `${id.slice(0, -1)}${k}`,
      parentUuid: k === 0 ? null : `${id.slice(0, -1)}${k - 1}`,
      timestamp: `2026-01-01T00:0${k}:00.000Z`,
      cwd: ws.cwd,
      sessionId: id,
      message: { role, content: [{ type: "text", text }] },
    });
  await writeFile(
    join(ws.home, ".claude", "projects", ws.encoded, `${id}.jsonl`),
    [row(0, "user", ask), row(1, "assistant", reply), ""].join("\n"),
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

async function shot(cdp: Session, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  const res = await cdp.send("Page.captureScreenshot", { format: "png" });
  await writeFile(
    join(SHOTS, `${name}.png`),
    Buffer.from(res.result.data, "base64"),
  );
}

async function openText(cdp: Session, text: string, settleMs = 1200) {
  const hit = await cdp.evaluate<{ x: number; y: number } | null>(`(() => {
    const e = [...document.querySelectorAll("*")].find((e) =>
      e.childElementCount === 0 && e.textContent.trim() === ${JSON.stringify(text)} &&
      e.getBoundingClientRect().width > 0);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!hit) throw new Error(`nothing reads ${JSON.stringify(text)}`);
  await cdp.click(hit.x, hit.y);
  await sleep(settleMs);
}

async function resize(cdp: Session, width: number, settleMs = 500) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height: 1100,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(settleMs);
}

/** The scroller on screen: other tabs stay mounted behind it. */
const PANE = `[...document.querySelectorAll("[data-table-room]")].find((p) => {
  const r = p.getBoundingClientRect();
  return r.width > 0 && p.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
})`;

interface Seen {
  left: number;
  right: number;
  width: number;
  /** Width of the table inside its frame. */
  inner: number;
  column: { left: number; right: number };
  /** Numbers and ids drawn on more than one line. */
  broken: string[];
  /** Cells whose text sticks out. */
  spilled: string[];
}
interface Look {
  pane: { left: number; right: number; sideways: number };
  tables: Seen[];
}

const LOOK = `(() => {
  const pane = ${PANE};
  const box = pane.getBoundingClientRect();
  const lines = (cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    const rects = [...range.getClientRects()];
    return rects.filter((r, i) => i === 0 || r.top > rects[i - 1].top + 10).length;
  };
  return {
    pane: { left: box.left, right: box.left + pane.clientWidth, sideways: pane.scrollWidth - pane.clientWidth },
    tables: [...pane.querySelectorAll(".md-table")].map((t) => {
      const frame = t.parentElement.getBoundingClientRect();
      const column = t.parentElement.parentElement.parentElement.getBoundingClientRect();
      const cells = [...t.querySelectorAll("td")];
      return {
        left: frame.left, right: frame.right, width: frame.width, inner: t.offsetWidth,
        column: { left: column.left, right: column.right },
        broken: cells.filter((c) => /^[+\\d.]\\S*( ms|%| \\/ -\\d+)$|^ses_/.test(c.textContent) && lines(c) > 1)
          .map((c) => c.textContent),
        spilled: cells.filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent),
      };
    }),
  };
})()`;
const look = (cdp: Session) => cdp.evaluate<Look>(LOOK);
const near = (a: number, b: number, by = 1.5) => Math.abs(a - b) <= by;

async function shapes(cdp: Session) {
  await resize(cdp, 1700);
  await openText(cdp, "Tables Shapes");
  const { pane, tables } = await look(cdp);
  const [mine, hug, fill, wide, scroll, , chinese] = tables;
  await shot(cdp, "shapes");

  check(
    "a small table hugs its content",
    hug.width < 400 && near(hug.left, hug.column.left),
    hug.width,
  );
  check(
    "a wrapping table fills the column exactly",
    near(fill.left, fill.column.left) && near(fill.right, fill.column.right),
  );
  check(
    "a table that needs it outgrows the column, centred on it",
    wide.width > wide.column.right - wide.column.left + 30 &&
      near(wide.column.left - wide.left, wide.right - wide.column.right),
    wide.width,
  );
  check(
    "a table too wide for the pane scrolls inside its own frame",
    scroll.inner > scroll.width + 50,
    { frame: scroll.width, table: scroll.inner },
  );
  check(
    "text without spaces wraps instead of holding its column open",
    near(chinese.width, 820) && chinese.inner <= chinese.width + 1,
    chinese.width,
  );
  check(
    "a table in a chat bubble stays in the bubble",
    mine.width <= mine.column.right - mine.column.left + 1,
  );
  check("the chat itself never scrolls sideways", pane.sideways === 0);
  check(
    "every table keeps clear of the pane's edges",
    tables.every((t) => t.left >= pane.left + 12 && t.right <= pane.right - 12),
  );
  check(
    "numbers and ids stay on one line",
    tables.every((t) => t.broken.length === 0),
    tables.flatMap((t) => t.broken),
  );
  check(
    "no cell's text sticks out",
    tables.every((t) => t.spilled.length === 0),
    tables.flatMap((t) => t.spilled),
  );

  const pinned = await cdp.evaluate<{ first: number[]; second: number[] }>(
    `(async () => {
      const t = [...${PANE}.querySelectorAll(".md-table")][4];
      const frame = t.parentElement;
      const x = (n) => t.rows[1].cells[n].getBoundingClientRect().left;
      const before = [x(0), x(1)];
      frame.scrollLeft = 200;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const after = [x(0), x(1)];
      frame.scrollLeft = 0;
      return { first: [before[0], after[0]], second: [before[1], after[1]] };
    })()`,
  );
  check(
    "the first column stays put while the rest scroll",
    near(pinned.first[0], pinned.first[1]) &&
      near(pinned.second[0] - 200, pinned.second[1]),
  );
}

async function resizing(cdp: Session) {
  const widths: number[][] = [];
  for (const w of [1000, 1200, 1400, 1550, 1700, 1850, 2000]) {
    await resize(cdp, w);
    const seen = await look(cdp);
    widths.push(seen.tables.map((t) => Math.round(t.width)));
    if (seen.pane.sideways > 0) check(`no sideways scroll at ${w}`, false);
  }
  check(
    "no table gets narrower as the window widens",
    widths.every((row, i) =>
      row.every((w, t) => i === 0 || w >= widths[i - 1][t] - 1),
    ),
    widths,
  );
  await resize(cdp, 1100);
  await resize(cdp, 1700);
  const back = (await look(cdp)).tables.map((t) => Math.round(t.width));
  check(
    "narrowing and widening again lands on the same widths",
    back.every((w, t) => near(w, widths[4][t], 1)),
    back,
  );

  // Sampled per frame, so an instant jump shows as two values only.
  await cdp.evaluate(`(() => {
    const frame = [...${PANE}.querySelectorAll(".md-table-frame")][3];
    window.__widths = [];
    const tick = () => { const r = frame.getBoundingClientRect(), p = ${PANE}.getBoundingClientRect(); window.__widths.push([Math.round(r.width), Math.round((r.left + r.right - p.left - p.right) / 2)]); if (window.__widths.length < 90) requestAnimationFrame(tick); };
    tick();
  })()`);
  await resize(cdp, 1900, 1800);
  const frames =
    await cdp.evaluate<[width: number, offCentre: number][]>("window.__widths");
  const glide = [...new Set(frames.map(([w]) => w))];
  check(
    "a wider window glides the table out, without bouncing",
    glide.length > 3 && glide.every((w, i) => i === 0 || w >= glide[i - 1] - 1),
    glide,
  );
  const offCentre = [...new Set(frames.map(([, off]) => off))];
  check(
    "and grows on both sides alike",
    Math.max(...offCentre) - Math.min(...offCentre) <= 6,
    offCentre,
  );
}

async function bubble(cdp: Session) {
  const seen = await cdp.evaluate<{ pad: string; width: number }>(`(() => {
    const t = ${PANE}.querySelector(".md-table");
    return { pad: getComputedStyle(t.rows[0].cells[0]).paddingLeft, width: t.offsetWidth };
  })()`);
  check(
    "a small table in a bubble is laid out like one in a reply",
    seen.pad === "12px" && seen.width >= 236 && seen.width < 280,
    seen,
  );
}

async function growing(cdp: Session, ws: Workspace) {
  await resize(cdp, 1700);
  await openText(cdp, "Tables Growing");
  await bubble(cdp);
  await cdp.evaluate(`(() => {
    window.__grow = [];
    const tick = () => {
      const t = [...(${PANE}?.querySelectorAll(".md-table") ?? [])].at(-1);
      if (t) window.__grow.push([Math.round(t.parentElement.getBoundingClientRect().width), "sized" in t.dataset]);
      window.__growing = requestAnimationFrame(tick);
    };
    tick();
  })()`);
  for (let rows = 3; rows <= WIDE_ROWS.length; rows++) {
    await writeChat(ws, "Tables Growing", table(WIDE_ROWS.slice(0, rows)));
    await sleep(700);
  }
  const frames = await cdp.evaluate<[number, boolean][]>(
    "(cancelAnimationFrame(window.__growing), window.__grow)",
  );
  const rows = await cdp.evaluate<number>(
    `[...${PANE}.querySelectorAll(".md-table")].at(-1).tBodies[0].rows.length`,
  );
  check("a table being written ends complete", rows === 7, rows);
  check(
    "it widens with its rows, and never gets narrower",
    frames.at(-1)![0] > 860 &&
      frames.every(([w], i) => i === 0 || w >= frames[i - 1][0] - 1),
    [...new Set(frames.map(([w]) => w))],
  );
  check(
    "and never shows an unsized frame",
    frames.every(([, sized]) => sized),
  );

  // The same rows under a list item, where the table can't outgrow its column.
  const nested = (rows: number) =>
    `- Checks:\n\n${table(WIDE_ROWS.slice(0, rows)).replace(/^/gm, "  ")}`;
  const nestedWidths: number[] = [];
  for (let rows = 2; rows <= 5; rows++) {
    await writeChat(ws, "Tables Growing", nested(rows));
    await sleep(700);
    nestedWidths.push((await look(cdp)).tables.at(-1)!.width);
  }
  check(
    "a table in a list never gets narrower as rows arrive",
    nestedWidths.every((w, i) => i === 0 || w >= nestedWidths[i - 1] - 1),
    nestedWidths,
  );

  await openText(cdp, "Tables Shapes");
  const grown = [...WIDE_ROWS, WIDE_ROWS[1].with(3, "+1,234,567 / -58")];
  await writeChat(ws, "Tables Growing", table(grown));
  await sleep(900);
  await openText(cdp, "Tables Growing");
  const shown = (await look(cdp)).tables.at(-1)!;
  check(
    "a table that changed in a hidden tab fits when shown",
    shown.broken.length + shown.spilled.length === 0,
    { width: shown.width, spilled: shown.spilled },
  );
}

async function longTable(cdp: Session) {
  await cdp.evaluate(`(() => {
    window.__blocked = [];
    new PerformanceObserver((l) => window.__blocked.push(...l.getEntries().map((e) => Math.round(e.duration))))
      .observe({ entryTypes: ["longtask"] });
  })()`);
  await openText(cdp, "Tables Long", 2500);
  const { tables } = await look(cdp);
  const open = Math.max(
    0,
    ...(await cdp.evaluate<number[]>("window.__blocked.splice(0)")),
  );
  check(
    "one freak row in 400 doesn't widen the table",
    near(tables[0].width, tables[0].column.right - tables[0].column.left),
  );
  check(
    "an id that is wider than its length suggests still fits",
    tables[0].spilled.length === 0,
    tables[0].spilled,
  );
  await resize(cdp, 1500, 800);
  const resized = Math.max(
    0,
    ...(await cdp.evaluate<number[]>("window.__blocked.splice(0)")),
  );
  console.log(
    `      400 rows: opening blocks ${open} ms, a resize ${resized} ms`,
  );
}

async function late(cdp: Session) {
  await resize(cdp, 1700);
  await openText(cdp, "Tables Late", 2500);
  await shot(cdp, "late");
  const seen = await cdp.evaluate<{
    buttons: number;
    rows: number[];
    pictures: number[];
  }>(`(() => {
    const [links, pictures] = ${PANE}.querySelectorAll(".md-table");
    return {
      buttons: links.querySelectorAll("td button").length,
      rows: [...links.querySelectorAll("td:first-child")].map((c) => c.clientHeight),
      pictures: [...pictures.querySelectorAll("img:not(button img)")].map((i) => Math.round(i.getBoundingClientRect().width)),
    };
  })()`);
  check(
    "a file link and the buttons it gains later share one line",
    seen.buttons >= 3 && seen.rows.every((h) => h < 40),
    seen,
  );
  check(
    "pictures in cells keep a readable size",
    seen.pictures.length === 2 && seen.pictures.every((w) => w > 250),
  );
}

async function readingFont(cdp: Session) {
  await openText(cdp, "Chat", 600);
  await openText(cdp, "Tables Shapes", 900);
  const measured = async (font: string) => {
    await cdp.evaluate(
      `document.documentElement.style.setProperty("--prose-font", ${JSON.stringify(font)})`,
    );
    await sleep(600);
    const { tables } = await look(cdp);
    return {
      width: tables[1].width,
      bubble: tables[0].width,
      over: tables.flatMap((t) => [...t.broken, ...t.spilled]),
    };
  };
  const before = await measured("Inter, system-ui, sans-serif");
  const mono = await measured('"JetBrains Mono", monospace');
  const after = await measured("Inter, system-ui, sans-serif");
  check(
    "a new reading font sizes open tables again, both ways",
    mono.width > before.width + 10 &&
      near(after.bubble, before.bubble) &&
      mono.over.length === 0 &&
      near(after.width, before.width),
    { before: before.width, mono, after: after.width },
  );
}

async function darkTheme(cdp: Session) {
  await openText(cdp, "Chat", 600);
  await openText(cdp, "Tables Shapes", 900);
  await cdp.evaluate(
    `document.querySelector("button[aria-label='Choose theme']").click()`,
  );
  await sleep(300);
  await cdp.evaluate(`[...document.querySelectorAll("button")]
    .find((b) => b.textContent.trim() === "Pierre Dark").click()`);
  await sleep(500);
  const seen = await cdp.evaluate<{ dark: boolean; same: boolean }>(`(() => {
    const cell = [...${PANE}.querySelectorAll(".md-table[data-sticky] td")][0];
    let surface = ${PANE};
    while (getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") surface = surface.parentElement;
    return {
      dark: document.documentElement.classList.contains("dark"),
      same: getComputedStyle(cell).backgroundColor === getComputedStyle(surface).backgroundColor,
    };
  })()`);
  await shot(cdp, "dark");
  check(
    "in the dark theme the pinned column matches the page behind it",
    seen.dark && seen.same,
    seen,
  );
}

async function preview(cdp: Session) {
  await resize(cdp, 1700);
  await openText(cdp, "Files", 1500);
  await openText(cdp, "tables.md", 2000);
  if (!(await cdp.evaluate<boolean>(`!!${PANE}?.querySelector(".md-table")`)))
    await openText(cdp, "Preview", 1500);
  const { pane, tables } = await look(cdp);
  await shot(cdp, "preview");
  check(
    "a previewed .md file lays out its tables the same way",
    tables.length === 6 &&
      tables[0].width < 400 &&
      tables[2].left < tables[2].column.left - 10 &&
      tables.every((t) => t.broken.length + t.spilled.length === 0) &&
      pane.sideways === 0,
    tables.map((t) => Math.round(t.width)),
  );
}

async function main() {
  await sweep();
  const ws = await workspace(DIR);
  for (const name of Object.keys(CHATS) as ChatName[])
    await writeChat(ws, name, CHATS[name].reply);
  await writeFile(join(ws.cwd, "tables.md"), CHATS["Tables Shapes"].reply);
  await mkdir(join(ws.cwd, "src"));
  for (const f of ["app", "shell", "window"])
    await writeFile(join(ws.cwd, "src", `${f}.ts`), "export {};\n");
  for (const f of ["before", "after"])
    await writeFile(
      join(ws.cwd, `${f}.svg`),
      `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="700"><rect width="1200" height="700" fill="#58a"/></svg>`,
    );
  await writeProjects(
    ws,
    Object.fromEntries(Object.entries(CHATS).map(([name, c]) => [c.id, name])),
  );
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
    await cdp.guard();
    await sleep(1500);
    await shapes(cdp);
    await resizing(cdp);
    await growing(cdp, ws);
    await longTable(cdp);
    await late(cdp);
    await preview(cdp);
    await readingFont(cdp);
    await darkTheme(cdp);
  } finally {
    cdp.close();
    await stop(PORT);
    await sweep();
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
