import { describe, expect, it } from "vitest";
import {
  cellKind,
  isNumeric,
  layoutTable,
  sampleRows,
  type Cell,
  type TableRoom,
} from "@plan/shared/lib/text/table-layout";

/** Every character is 7 px wide, so widths are easy to reason about. */
const cell = (raw: string): Cell => {
  const code = /^`.*`$/.test(raw);
  const text = raw.replaceAll("`", "");
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ({ width: w.length * 7, space: 4 }));
  return { text, code, words };
};
const layout = (head: string[], rows: string[][], room: TableRoom) => {
  const cells = rows.map((row) => row.map(cell));
  const end = head.map((_, j) =>
    isNumeric(cells.map((row) => cellKind(row[j] ?? cell("")))),
  );
  return layoutTable(head.map(cell), cells, end, room);
};
const total = (columns: number[]) => columns.reduce((a, b) => a + b, 0);
const repeat = (n: number, row: (i: number) => string[]) =>
  Array.from({ length: n }, (_, i) => row(i));

const NOTE =
  "Verified across sleep and reconnect with zero dropped frames on every build we tried";
const PRS = {
  head: ["PR", "Title", "Flag", "Diff", "Notes"],
  rows: repeat(7, (i) => [
    `example#${75980 + i}`,
    "feat(server): add image variants and byte ranges for stored media",
    "`compact-image-previews`",
    `+${1000 + i} / -87`,
    NOTE,
  ]),
};
const STAGES = {
  head: ["Stage", ...repeat(18, (i) => [`Metric ${i}`]).flat()],
  rows: repeat(5, (r) => [
    `\`stage_${r}\``,
    ...repeat(18, (i) => [`${r}${i}.42 ms`]).flat(),
  ]),
};

describe("cellKind", () => {
  it.each([
    ["", "empty"],
    ["—", "empty"],
    ["n/a", "empty"],
    ["4.2 ms", "number"],
    ["$2,220", "number"],
    ["99.98%", "number"],
    ["+1,152 / -87", "number"],
    ["12 → 48 MB", "number"],
    ["#447", "token"],
    ["v2.1.334", "token"],
    ["ses_8f2a", "token"],
    ["84d83f0", "token"],
    ["✅", "token"],
    ["84d83f0c1b2a39485766554433221100ffeeddcc", "label"],
    ["读取会话时保持滚动位置不变直到新的内容到达", "prose"],
    ["Healthy", "label"],
    ["Auth token refresh", "label"],
    ["src/main/terminal.ts", "code"],
    [NOTE, "prose"],
  ])("%s is %s", (text, kind) => {
    expect(cellKind({ text, code: false })).toBe(kind);
  });

  it("treats a cell that is one code span as code", () => {
    expect(cellKind({ text: "trigram_mmap", code: true })).toBe("code");
  });
});

describe("isNumeric", () => {
  it("allows a few words among the numbers, and ignores gaps", () => {
    expect(isNumeric(["number", "number", "empty", "label"])).toBe(true);
    expect(isNumeric(["number", "label"])).toBe(false);
    expect(isNumeric(["empty", "empty"])).toBe(false);
  });
});

describe("sampleRows", () => {
  it("reads short tables whole", () => {
    expect(sampleRows(repeat(64, () => []).map(() => [1]))).toHaveLength(64);
  });
  it("caps long ones, and never misses the widest cell", () => {
    const lengths = Array.from({ length: 5000 }, (_, i) => [
      5,
      i === 3111 ? 400 : 8,
    ]);
    const rows = sampleRows(lengths);
    expect(rows.length).toBeLessThanOrEqual(64);
    expect(rows).toContain(3111);
    expect([rows[0], rows.at(-1)]).toEqual([0, 4999]);
  });
  it("skips columns with nothing to show", () => {
    const lengths = Array.from({ length: 200 }, () => [0]);
    expect(sampleRows(lengths)).toHaveLength(32);
  });
});

describe("layoutTable", () => {
  const room = { column: 820, max: 1100 };

  it("hugs a small table", () => {
    const { width, columns } = layout(
      ["Env", "Status", "Uptime"],
      [
        ["Staging", "Healthy", "99.98%"],
        ["Production", "Healthy", "99.99%"],
      ],
      room,
    );
    expect(width).toBeLessThan(300);
    expect(total(columns)).toBeCloseTo(width);
    expect(columns[0]).toBeGreaterThanOrEqual("Production".length * 7 + 24);
  });

  it("wraps a long header over short values", () => {
    const { width } = layout(
      [
        "DAU",
        ...repeat(3, () => ["Uncached origin requests (monthly)"]).flat(),
      ],
      repeat(4, (i) => [`${i + 1}00k`, "$148", "$19", "$12"]),
      room,
    );
    expect(width).toBeLessThan(600);
  });

  it("fills the column when a cell wraps", () => {
    const { width } = layout(
      ["Issue", "Fix"],
      repeat(3, () => ["Idle timer wakeups", `${NOTE}. ${NOTE}.`]),
      room,
    );
    expect(width).toBe(820);
  });

  it("keeps numbers and ids whole while prose gives way", () => {
    const { columns } = layout(PRS.head, PRS.rows, { column: 700, max: 700 });
    expect(columns[3]).toBeGreaterThanOrEqual("+1000 / -87".length * 7);
    expect(columns[4]).toBeLessThan(NOTE.length * 7);
  });

  it("never makes a column narrower than a number or id in it", () => {
    const id = "toolu_01abcdefgh";
    const { columns } = layout(
      ["Call", "Message"],
      [
        ["Read a file", NOTE],
        [id, NOTE],
        ["Edit it", NOTE],
      ],
      { column: 260, max: 260 },
    );
    expect(cellKind({ text: id, code: false })).toBe("token");
    expect(columns[0]).toBeGreaterThanOrEqual(id.length * 7);
  });

  it("outgrows the column when that saves enough lines", () => {
    expect(layout(PRS.head, PRS.rows, room).width).toBeGreaterThan(860);
  });

  it("scrolls when even the narrowest columns don't fit", () => {
    const wide = layout(STAGES.head, STAGES.rows, room);
    expect(wide).toMatchObject({ scrolls: true, width: 1100 });
    expect(total(wide.columns)).toBeGreaterThan(1100);
  });

  it("never gets narrower as the room widens", () => {
    for (const { head, rows } of [PRS, STAGES]) {
      let last = 0;
      for (let pane = 400; pane <= 1800; pane += 20) {
        const { width } = layout(head, rows, {
          column: Math.min(pane, 820),
          max: pane,
        });
        expect(width).toBeGreaterThanOrEqual(last - 1);
        last = width;
      }
    }
  });

  it("never gets narrower while rows are still arriving", () => {
    let min = 0;
    for (let n = 1; n <= PRS.rows.length; n++) {
      const { width } = layout(PRS.head, PRS.rows.slice(0, n), {
        ...room,
        min,
      });
      expect(width).toBeGreaterThanOrEqual(min);
      min = width;
    }
  });

  it("copes with missing cells, no rows and empty headers", () => {
    for (const [head, rows] of [
      [["A", "B"], [["one"]]],
      [["A", "B"], []],
      [["", ""], [["", ""]]],
    ] as [string[], string[][]][]) {
      const { width, columns } = layout(head, rows, room);
      expect(columns).toHaveLength(2);
      expect(columns.every((w) => Number.isFinite(w) && w > 0)).toBe(true);
      expect(width).toBeGreaterThan(0);
    }
  });
});
