/**
 * Column widths for a markdown table, chosen by what its cells hold.
 *
 * Browser auto layout squeezes every column by the same fraction, so a wide
 * table splits numbers over two lines while a long header stretches a column of
 * short values. Here every wrapped line has a price that depends on the cell: a
 * number must stay whole, prose wraps almost for free. The widths with the
 * lowest total price win, and the table leaves its text column only when that
 * saves enough lines.
 *
 * The model and most of its constants follow Rune's "optimal" table layout,
 * which OpenCode Desktop uses (github.com/anomalyco/rune, MIT, (c) 2026
 * Anomaly). Pure: callers measure the text, so it is testable without a DOM.
 */

/** One unbreakable run of text: its width, and the space before it. */
export interface Word {
  width: number;
  space: number;
}

export interface Cell {
  text: string;
  /** The whole cell is one inline code span, which may break anywhere. */
  code: boolean;
  words: Word[];
}

export type CellKind =
  | "empty"
  | "number"
  | "token"
  | "label"
  | "code"
  | "prose";

export interface TableRoom {
  /** The text column the table sits in. */
  column: number;
  /** The widest it may grow, centred on that column. */
  max: number;
  /** While a table is still being written it never gets narrower than this. */
  min?: number;
}

export interface TableLayout {
  /** Outer width. Past `room.column` the table is centred on the column. */
  width: number;
  columns: number[];
  /** Cell padding on each side, when tighter than usual to make it fit. */
  tightPad?: number;
  /** The columns are wider than `width`: scroll sideways. */
  scrolls: boolean;
}

/** Extra padding on each side where a right-aligned column meets a left one. */
export const SEAM = 4;

/** A table this close to filling the column fills it. */
const SNAP = 64;
/** Widths tried past the column. The steps are fixed, so a growing window only
 *  ever adds wider choices and never makes a table narrower. */
const BLEED_FIRST = 40;
const BLEED_STEP = 44;
const WIDE_MAX = 1120;
/** No table gets wider than this, however wide the window. */
export const WIDEST = 1440;

const MAX_WIDTHS_PER_COLUMN = 18;
const SAMPLE_EVEN = 32;
const SAMPLE_WIDEST = 8;
const SAMPLE_MAX = 64;

// ---------------------------------------------------------------- cell kinds

const UNIT =
  "%|[x×]|[kKMGT]i?B(?:/s)?|[nµu]?s|ms|sec|min|hrs?|h|d|fps|[kMG]?Hz|px|pt|[kKMB]|(?:tok|req|ops)/s";
const AMOUNT = `[~≈<>≤≥±+−-]?\\s?[$€£¥]?\\d[\\d.,_]*(?:\\s?(?:${UNIT}))?`;
const NUMBER = new RegExp(
  `^${AMOUNT}(?:\\s?(?:->|→|–|—|-|/)\\s?${AMOUNT})?(?:\\s?\\([+−-]?\\d[\\d.,]*%?\\))?$`,
);
const ID =
  /^(?:(?:PR ?)?#\d+|v?\d+(?:\.\d+)+(?:-[\w.]+)?|[0-9a-f]{7,40}|[A-Z]{1,5}-?\d+|(?=\w*\d)[a-z]{2,5}_[a-z0-9]{4,})$/i;
const MARK = /^[\p{Extended_Pictographic}✓✗✔✘]/u;
const PLACEHOLDER = /^(?:[—–-]|\.{3}|n\/?a|none|tbd)?$/i;
/** Longer ones are better broken than kept whole. */
const WHOLE_MAX = 24;
/** Scripts written without spaces, where a line may break between letters. */
export const UNSPACED =
  "[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}]";
const EACH_UNSPACED = new RegExp(UNSPACED, "gu");
const PATH = /^\S*(?:\/|\\|::|\.[a-z]{1,5}$)\S*$/i;

export function cellKind(cell: Pick<Cell, "text" | "code">): CellKind {
  const text = cell.text.trim();
  if (PLACEHOLDER.test(text)) return "empty";
  const words =
    text.split(/\s+/).length + (text.match(EACH_UNSPACED)?.length ?? 0) / 2;
  if (text.length <= WHOLE_MAX) {
    if (NUMBER.test(text)) return "number";
    if (ID.test(text) || (MARK.test(text) && words <= 2 && text.length <= 14))
      return "token";
  }
  if ((cell.code && words <= 3) || (text.length >= 10 && PATH.test(text)))
    return "code";
  return words >= 6 || text.length >= 42 ? "prose" : "label";
}

function columnKind(kinds: CellKind[]): CellKind {
  const filled = kinds.filter((k) => k !== "empty");
  if (filled.length === 0) return "empty";
  const share = (kind: CellKind) =>
    filled.filter((k) => k === kind).length / filled.length;
  for (const kind of ["number", "token", "code", "prose", "label"] as const)
    if (share(kind) >= 0.55) return kind;
  return share("prose") >= 0.3 ? "prose" : "label";
}

/** Columns that read as figures, so they right-align unless told otherwise. */
export function isNumeric(kinds: CellKind[]): boolean {
  const filled = kinds.filter((k) => k !== "empty");
  return (
    filled.length > 0 &&
    filled.filter((k) => k === "number").length / filled.length >= 0.65
  );
}

/**
 * The rows that decide the widths. A long table is judged by evenly spaced rows
 * plus each column's widest cells, so its cost stays flat and one freak row is
 * seen without speaking for the rest.
 */
export function sampleRows(lengths: number[][]): number[] {
  const count = lengths.length;
  if (count <= SAMPLE_MAX) return lengths.map((_, i) => i);
  const picked = new Set<number>();
  for (let k = 0; k < SAMPLE_EVEN; k++)
    picked.add(Math.floor((k * (count - 1)) / (SAMPLE_EVEN - 1)));
  const widest = lengths[0].map((_, col) =>
    lengths
      .map((row, i) => [row[col] ?? 0, i] as const)
      .sort((a, b) => b[0] - a[0])
      .slice(0, SAMPLE_WIDEST),
  );
  for (let rank = 0; rank < SAMPLE_WIDEST; rank++)
    for (const column of widest)
      if (picked.size < SAMPLE_MAX && column[rank][0] > 0)
        picked.add(column[rank][1]);
  return [...picked].sort((a, b) => a - b);
}

// ------------------------------------------------------------------ wrapping

interface Wrapped {
  lines: number;
  /** Words split because they are wider than the column. */
  splits: number;
  /** The last line is a leftover word. */
  orphan: boolean;
}

function wrap(words: Word[], width: number): Wrapped {
  let lines = 1;
  let splits = 0;
  let line = 0;
  let widest = 0;
  for (const word of words) {
    if (line > 0 && line + word.space + word.width <= width) {
      line += word.space + word.width;
    } else {
      if (line > 0) lines++;
      const extra = Math.max(0, Math.ceil(word.width / width) - 1);
      lines += extra;
      splits += extra;
      line = word.width - extra * width;
    }
    widest = Math.max(widest, line);
  }
  const orphan = lines > 1 && widest > 65 && line < Math.min(46, width * 0.26);
  return { lines, splits, orphan };
}

const naturalWidth = (words: Word[]): number =>
  words.reduce((sum, w, i) => sum + w.width + (i > 0 ? w.space : 0), 0);
const longestWord = (words: Word[]): number =>
  words.reduce((max, w) => Math.max(max, w.width), 0);

/** The narrowest width that keeps `words` within `lines` lines. */
function widthForLines(
  words: Word[],
  lines: number,
  from: number,
  to: number,
): number {
  if (wrap(words, from).lines <= lines) return from;
  let lo = from;
  let hi = to;
  for (let step = 0; step < 8; step++) {
    const mid = (lo + hi) / 2;
    if (wrap(words, mid).lines <= lines) hi = mid;
    else lo = mid;
  }
  return Math.ceil(hi);
}

// ------------------------------------------------------------------- columns

interface Density {
  pad: number;
  proseMin: number;
  codeMax: number;
  /** A longer word may be split rather than hold its column open. */
  wordMax: number;
  compact: boolean;
}

const COMFORTABLE: Density = {
  pad: 12,
  proseMin: 170,
  codeMax: 360,
  wordMax: 190,
  compact: false,
};
const compact = (columns: number): Density => ({
  pad: columns >= 8 ? 8 : 9,
  proseMin: 132,
  codeMax: 420,
  wordMax: 145,
  compact: true,
});
const PROSE_MAX = 520;

/** What a column costs at one width. */
interface Choice {
  /** Padding included. */
  width: number;
  headLines: number;
  /** Lines per sampled row. */
  lines: number[];
  /** The price of what happens inside this column alone. */
  price: number;
}

interface Column {
  kind: CellKind;
  /** Its widest cell on one line, padding included. */
  natural: number;
  /** A readable width once the table scrolls anyway. */
  scrollWidth: number;
  /** Only widths where some cell loses a line are worth trying. */
  choices: Choice[];
}

/** Price of one extra wrapped line. */
const WRAP_PRICE: Record<CellKind, number> = {
  number: 16,
  token: 14,
  label: 1.4,
  code: 1.4,
  prose: 0.06,
  empty: 0,
};

const quantile = (values: number[], q: number): number => {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  return sorted[Math.round((sorted.length - 1) * q)] ?? 0;
};

function buildColumn(
  head: Cell,
  cells: Cell[],
  first: boolean,
  density: Density,
  padding: number,
): Column {
  const kinds = cells.map(cellKind);
  const kind = columnKind(kinds);
  const widths = cells.map((c) => naturalWidth(c.words));
  const headFull = naturalWidth(head.words);
  const headWord = longestWord(head.words);
  const bodyMax = Math.max(0, ...widths);
  const typical = quantile(widths, 0.85);
  const full = Math.max(bodyMax, headFull);
  const word = Math.min(
    density.wordMax,
    Math.max(0, ...cells.map((c) => longestWord(c.words))),
  );
  const headMin = Math.min(
    headFull,
    widthForLines(
      head.words,
      density.compact || headFull > 220 ? 3 : 2,
      Math.max(1, Math.min(headWord, density.wordMax)),
      Math.max(1, headFull),
    ),
  );

  // Numbers and ids are never broken, so no column is narrower than its own.
  const whole = widths.filter(
    (_, i) => kinds[i] === "number" || kinds[i] === "token",
  );
  let min = Math.max(22, headMin, ...whole);
  let max = PROSE_MAX - padding;
  if (kind === "label") {
    const floor = density.compact ? 76 : first ? 112 : 92;
    min = Math.max(min, word, Math.min(typical, floor));
    max = 280;
  } else if (kind === "code") {
    min = Math.max(min, word, Math.min(typical, density.compact ? 92 : 130));
    max = Math.max(density.codeMax - padding, Math.min(bodyMax, 420));
  } else if (kind === "prose") {
    const heavy = typical > 360 || bodyMax > 650;
    const floor = density.compact
      ? heavy
        ? 140
        : Math.max(88, density.proseMin - padding)
      : heavy
        ? 185
        : Math.max(130, density.proseMin - padding - 20);
    min = Math.max(min, word, Math.min(bodyMax, floor));
  }
  max = Math.max(min, Math.min(full, max));

  const tried = [min, max, headFull, bodyMax, typical];
  if (headFull > min) tried.push(widthForLines(head.words, 2, min, headFull));
  const widestFirst = cells
    .map((_, i) => i)
    .sort((a, b) => widths[b] - widths[a])
    .slice(0, 14);
  for (const i of widestFirst) {
    const { words } = cells[i];
    const most = wrap(words, min).lines;
    const least = wrap(words, max).lines;
    const steps = kind === "prose" ? 6 : 3;
    for (let n = least; n < most && n <= least + steps; n++)
      tried.push(widthForLines(words, n, min, max));
  }
  let inner = tried
    .filter((w) => w >= min && w <= max)
    .sort((a, b) => a - b)
    .filter((w, i, all) => i === 0 || w - all[i - 1] >= 1);
  if (inner.length > MAX_WIDTHS_PER_COLUMN) {
    const all = inner;
    inner = Array.from(
      { length: MAX_WIDTHS_PER_COLUMN },
      (_, i) =>
        all[Math.round((i * (all.length - 1)) / (MAX_WIDTHS_PER_COLUMN - 1))],
    );
  }

  // Long headers over short values are meant to wrap; other headers less so.
  const longHead = headFull > 72 && headFull > Math.max(20, bodyMax) * 1.55;
  const rowScale = Math.min(2, Math.sqrt(cells.length / 4));
  const choices = inner.map((width): Choice => {
    const h = wrap(head.words, width);
    let price = 0;
    if (h.lines === 2) price += density.compact ? 0.12 : longHead ? 0.35 : 0.9;
    if (h.lines === 3)
      price += density.compact ? 1.8 : headFull > 220 ? 3.5 : 10;
    if (h.lines > 3) price += 28 + (h.lines - 3) * 12;
    price += h.splits * 16 + (h.orphan ? 3 : 0);

    const lines = cells.map((cell, i) => {
      const w = wrap(cell.words, width);
      const extra = w.lines - 1;
      price += extra * WRAP_PRICE[kinds[i]] + w.splits * 14;
      if (kinds[i] === "label") price += Math.max(0, extra - 1) * 4;
      if (w.orphan) price += 3.2;
      if (width < 105 && extra > 1) price += (extra - 1) * 4.5;
      return w.lines;
    });
    if (kind === "prose" && bodyMax > 180) {
      const sweet = bodyMax > 550 ? 260 : bodyMax > 300 ? 200 : 155;
      if (width < sweet) price += ((sweet - width) / 35) ** 2 * 1.15 * rowScale;
    }
    // Empty space: a header, or one long cell, holding a short column open.
    const bare = Math.max(0, width - Math.max(bodyMax, 24) - 28) / 110;
    const outlier =
      cells.length >= 4
        ? Math.max(0, Math.min(width, bodyMax) - typical - 72) / 280
        : 0;
    price = price * 0.825 + (bare * 0.9 + outlier * 0.45) * rowScale * 0.5;
    return { width: width + padding, headLines: h.lines, lines, price };
  });

  const roomy = kind === "prose" || kind === "code" ? 240 : 180;
  return {
    kind,
    natural: bodyMax + padding,
    scrollWidth:
      Math.max(min, Math.min(full, typical > 260 ? 340 : roomy)) + padding,
    choices,
  };
}

// -------------------------------------------------------------------- solver

/** Price of a row `lines` tall. Gentle up to three lines, steep after five. */
const rowPrice = (lines: number): number =>
  lines <= 3
    ? lines - 1
    : 2 + (lines - 3) * 1.35 + Math.max(0, lines - 5) ** 1.55 * 0.95;

interface Widths {
  /** One index into `choices` per column. */
  at: number[];
  width: number;
  price: number;
}

const rowHeights = (columns: Column[], at: number[]): number[] =>
  columns[0].choices[0].lines.map((_, row) =>
    columns.reduce((m, c, j) => Math.max(m, c.choices[at[j]].lines[row]), 1),
  );

function priceOf(columns: Column[], at: number[]): number {
  let price = 0;
  let headLines = 1;
  for (let j = 0; j < columns.length; j++) {
    const choice = columns[j].choices[at[j]];
    price += choice.price;
    headLines = Math.max(headLines, choice.headLines);
  }
  if (headLines > 1) price += 0.65 + (headLines - 2) * 7.5;
  const rows = columns[0].choices[0].lines.length;
  for (let row = 0; row < rows; row++) {
    let tallest = 1;
    let second = 1;
    for (let j = 0; j < columns.length; j++) {
      const lines = columns[j].choices[at[j]].lines[row];
      if (lines >= tallest) {
        second = tallest;
        tallest = lines;
      } else if (lines > second) second = lines;
    }
    price += rowPrice(tallest);
    // One tall cell that leaves every neighbour blank below its first lines.
    if (columns.length >= 5 && tallest >= 4 && tallest > second + 1)
      price +=
        (tallest - second - 1) * 0.85 * (1 + (columns.length - 4) * 0.22);
  }
  return price;
}

/** Spend the free width where each pixel lowers the price the most. */
function grow(columns: Column[], from: Widths, budget: number): Widths {
  const at = [...from.at];
  let { width, price } = from;
  for (;;) {
    let best: { j: number; k: number; price: number; rate: number } | null =
      null;
    for (let j = 0; j < columns.length; j++) {
      const { choices } = columns[j];
      const now = at[j];
      for (let k = now + 1; k < choices.length; k++) {
        const added = choices[k].width - choices[now].width;
        if (width + added > budget) break;
        at[j] = k;
        const next = priceOf(columns, at);
        const rate = (price - next) / Math.max(1, added);
        if (rate > (best?.rate ?? 0.0004)) best = { j, k, price: next, rate };
      }
      at[j] = now;
    }
    if (!best) return { at, width, price };
    const { choices } = columns[best.j];
    width += choices[best.k].width - choices[at[best.j]].width;
    at[best.j] = best.k;
    price = best.price;
  }
}

/** Take a step back in one or two columns when the width does more elsewhere:
 *  a big saving no single step could afford. */
function swap(columns: Column[], from: Widths, budget: number): Widths {
  let best = from;
  const pairs = columns.length <= 8;
  for (let round = 0; round < 4; round++) {
    const base = best;
    const back = (pick: Widths, j: number): Widths | null => {
      if (pick.at[j] === 0) return null;
      const at = [...pick.at];
      at[j]--;
      const { choices } = columns[j];
      const width =
        pick.width - choices[pick.at[j]].width + choices[at[j]].width;
      return { at, width, price: priceOf(columns, at) };
    };
    const attempt = (pick: Widths) => {
      const next = grow(columns, pick, budget);
      if (next.price < best.price - 0.02) best = next;
    };
    for (let a = 0; a < columns.length; a++) {
      const one = back(base, a);
      if (!one) continue;
      attempt(one);
      for (let b = a; pairs && b < columns.length; b++) {
        const two = back(one, b);
        if (two) attempt(two);
      }
    }
    if (best === base) return best;
  }
  return best;
}

const narrowest = (columns: Column[]): Widths => {
  const at = columns.map(() => 0);
  return {
    at,
    width: columns.reduce((sum, c) => sum + c.choices[0].width, 0),
    price: priceOf(columns, at),
  };
};

/** Price of leaving the text column by `extra` px. The entry toll is steep, so
 *  a table either stays in or is clearly wide. */
function bleedPrice(columns: Column[], extra: number): number {
  if (extra <= 0) return 0;
  const count = (kind: CellKind) =>
    columns.filter((c) => c.kind === kind).length;
  const n = columns.length;
  const reluctance =
    n <= 2
      ? count("prose") >= 2
        ? 2.6
        : 4.2
      : n === 3
        ? count("prose") >= 3
          ? 0.95
          : 1.35
        : n === 4
          ? 0.9
          : count("number") + count("token") >= 3
            ? 0.55
            : 0.7;
  const rows = columns[0].choices[0].lines.length;
  return (
    1.05 *
    (15.5 + (0.8 * extra) / 100) *
    reluctance *
    Math.max(1, Math.sqrt(rows / 5))
  );
}

interface Fit {
  columns: Column[];
  pick: Widths;
  /** Total lines, and the tallest row. */
  lines: number;
  tallest: number;
}

/** The best outer width up to `max`, or null when even the narrowest columns
 *  don't fit. */
function fit(columns: Column[], room: TableRoom, max: number): Fit | null {
  const start = narrowest(columns);
  if (start.width > max) return null;
  const outer = [Math.max(room.column, room.min ?? 0), start.width];
  for (let w = room.column + BLEED_FIRST; w <= max; w += BLEED_STEP)
    outer.push(w);
  if (WIDE_MAX <= max) outer.push(WIDE_MAX);

  let best: Fit | null = null;
  let bestTotal = Infinity;
  for (const width of [...new Set(outer)].sort((a, b) => a - b)) {
    if (width < start.width || width < outer[0] || width > max) continue;
    const pick = swap(columns, grow(columns, start, width), width);
    const heights = rowHeights(columns, pick.at);
    const lines = heights.reduce((a, b) => a + b, 0);
    const total = pick.price + bleedPrice(columns, pick.width - room.column);
    if (!best || (total < bestTotal && lines <= best.lines)) {
      best = { columns, pick, lines, tallest: Math.max(...heights) };
      bestTotal = total;
    }
  }
  return best;
}

/** Hand spare width to the columns that still wrap, up to one line each. */
function fill(columns: Column[], widths: number[], total: number): number[] {
  const out = [...widths];
  let spare = total - out.reduce((a, b) => a + b, 0);
  // A label that is nearly on one line gets there first.
  const order = columns
    .map((c, j) => ({ j, need: c.natural - out[j], prose: c.kind === "prose" }))
    .filter((c) => c.need > 0)
    .sort((a, b) => Number(a.prose) - Number(b.prose) || a.need - b.need);
  for (const { j, need } of order) {
    if (need > spare) continue;
    out[j] += need;
    spare -= need;
  }
  const open = order.filter(({ j }) => columns[j].natural - out[j] > 0);
  const weight = open.reduce((sum, c) => sum + Math.sqrt(c.need), 0);
  for (const { j, need } of open) out[j] += (spare * Math.sqrt(need)) / weight;
  return out;
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
const scaleTo = (widths: number[], total: number): number[] =>
  widths.map((w) => (w * total) / sum(widths));

export function layoutTable(
  head: Cell[],
  rows: Cell[][],
  /** Which columns are right-aligned. */
  end: boolean[],
  room: TableRoom,
): TableLayout {
  const blank: Cell = { text: "", code: false, words: [] };
  const build = (density: Density): Column[] =>
    head.map((h, j) => {
      const seams =
        Number(end[j] && j + 1 < head.length && !end[j + 1]) +
        Number(j > 0 && end[j - 1] && !end[j]);
      return buildColumn(
        h,
        rows.map((row) => row[j] ?? blank),
        j === 0,
        density,
        // The cell's borders are part of its width, and a browser rounds
        // columns to whole pixels.
        2 * density.pad + seams * SEAM + (j === 0 ? 3 : 2),
      );
    });
  const wide = Math.max(room.column, Math.min(room.max, WIDE_MAX));
  const rescue = Math.max(wide, Math.min(room.max, WIDEST));

  let density = COMFORTABLE;
  const columns = build(density);
  let best = fit(columns, room, wide);
  if (rescue > wide && (!best || (head.length >= 6 && best.tallest >= 8))) {
    const wider = fit(columns, room, rescue);
    if (wider && (!best || wider.lines + 6 <= best.lines)) best = wider;
  }
  if (!best || (head.length >= 7 && best.tallest >= 6)) {
    const tight = compact(head.length);
    const tighter = fit(build(tight), room, rescue);
    if (tighter && (!best || tighter.lines + 3 < best.lines)) {
      best = tighter;
      density = tight;
    }
  }
  if (!best) {
    return {
      width: rescue,
      columns: columns.map((c) => c.scrollWidth),
      scrolls: true,
    };
  }

  let widths = best.pick.at.map((k, j) => best.columns[j].choices[k].width);
  const wraps = widths.some((w, j) => w < best.columns[j].natural);
  const used = sum(widths);
  let width = Math.max(used, room.min ?? 0);
  if (width <= room.column && (wraps || room.column - width <= SNAP))
    width = room.column;
  if (wraps) widths = fill(best.columns, widths, width);
  // Every cell is on one line now and there is still room: hug the content.
  const filled = sum(widths);
  if (wraps && room.column - filled > SNAP)
    width = Math.max(filled, room.min ?? 0);
  widths = scaleTo(widths, width);
  return {
    width,
    columns: widths,
    tightPad: density.compact ? density.pad : undefined,
    scrolls: false,
  };
}
