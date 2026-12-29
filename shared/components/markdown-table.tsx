import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";
import {
  layoutTable,
  sampleRows,
  UNSPACED,
  WIDEST,
  type Cell,
  type TableLayout,
  type Word,
} from "../lib/text/table-layout";
import { cn } from "../lib/utils";

// A host lets tables outgrow their text column with two attributes:
// `data-wide-tables` around the <Markdown>, which must be centred, and
// `data-table-room` on the scroller whose width they may use.

/** Kept clear on each side of a table that outgrows its column. */
const ROOM_MARGIN = 48;
/** The first column stays put while the rest scroll, up to this share. */
const STICKY_SHARE = 0.45;

// ------------------------------------------------------------------ measuring

/** Inline code's own padding and border, left and right together. */
const CODE_CHIP = 14;

const widthsByFont = new Map<string, Map<string, number>>();
let canvas: CanvasRenderingContext2D | null = null;

function textWidth(text: string, font: string): number {
  let widths = widthsByFont.get(font);
  if (!widths || widths.size > 20_000)
    widthsByFont.set(font, (widths = new Map()));
  let width = widths.get(text);
  if (width === undefined) {
    canvas ??= document.createElement("canvas").getContext("2d");
    if (!canvas) return 0;
    canvas.font = font;
    width = canvas.measureText(text).width;
    widths.set(text, width);
  }
  return width;
}

interface Fonts {
  body: string;
  strong: string;
  code: string;
}

/** Everything about a table's surroundings its layout depends on. */
interface Room {
  /** Width of the text column. */
  column: number;
  /** Width of the scroller a wide table may use, or 0. */
  pane: number;
  wide: boolean;
  fonts: Fonts;
}

/** Null in a hidden tab: reading a size there would lay the whole tab out. */
function readRoom(table: HTMLTableElement): Room | null {
  if (!table.checkVisibility()) return null;
  const parent = table.closest(".md-table-outer")!.parentElement!;
  const { paddingLeft, paddingRight } = getComputedStyle(parent);
  const style = getComputedStyle(table);
  const size = parseFloat(style.fontSize);
  const mono = style.getPropertyValue("--font-mono") || "monospace";
  return {
    column:
      parent.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight),
    pane: table.closest("[data-table-room]")?.clientWidth ?? 0,
    wide: parent.parentElement?.hasAttribute("data-wide-tables") ?? false,
    fonts: {
      body: `400 ${size}px ${style.fontFamily}`,
      strong: `600 ${size}px ${style.fontFamily}`,
      code: `400 ${size * 0.85}px ${mono}`,
    },
  };
}

/** Right-aligned cells use tabular figures: digits and signs as wide as a 0. */
const tabular = (text: string) => text.replace(/[\d+\-−~≈<>≤≥=±]/g, "0");

/** Where a line may break besides at a space: after a hyphen that isn't a
 *  minus, and between letters of a script written without spaces. */
const BREAKS = new RegExp(
  `(?<=[^-]-)(?=[^\\d-])|(?<=${UNSPACED})(?=${UNSPACED})`,
  "u",
);

/** The unbreakable runs of a rendered cell, as wide as they are drawn. */
function readCell(
  cell: Element,
  fonts: Fonts,
  base: string,
  figures = false,
): Cell {
  const words: Word[] = [];
  let text = "";
  let space = 0;
  let joins = false;
  let codeLength = 0;
  const add = (width: number) => {
    if (joins) words[words.length - 1].width += width;
    else words.push({ width, space });
    joins = true;
    space = 0;
  };
  const walk = (node: Node, font: string) => {
    if (node instanceof Element) {
      // Icons, and the buttons a host adds beside a link.
      if (!node.textContent || node.hasAttribute("data-find-skip")) {
        const { marginLeft, marginRight } = getComputedStyle(node);
        const margins = parseFloat(marginLeft) + parseFloat(marginRight);
        add(node.getBoundingClientRect().width + (margins || 0));
        return;
      }
      const code = node.tagName === "CODE";
      if (code) {
        codeLength += node.textContent?.length ?? 0;
        font = fonts.code;
        add(CODE_CHIP / 2);
      } else if (node.tagName === "STRONG") font = fonts.strong;
      for (const child of node.childNodes) walk(child, font);
      if (code) add(CODE_CHIP / 2);
      return;
    }
    text += node.nodeValue;
    for (const chunk of (node.nodeValue ?? "").split(/([ \t\n]+)/)) {
      if (!chunk) continue;
      if (/^[ \t\n]/.test(chunk)) {
        space = textWidth(" ", font);
        joins = false;
        continue;
      }
      chunk.split(BREAKS).forEach((piece, i) => {
        if (i > 0) joins = false;
        add(textWidth(figures ? tabular(piece) : piece, font));
      });
    }
  };
  for (const child of cell.childNodes) walk(child, base);
  return {
    text,
    code: codeLength > 0 && codeLength >= text.trim().length * 0.72,
    words,
  };
}

// ------------------------------------------------------------------- applying

/** What the layout needs to know about a table's content. */
interface Content {
  /** The fonts it was measured in. */
  fonts: string;
  head: Cell[];
  rows: Cell[][];
  /** Right-aligned columns. */
  end: boolean[];
}

function readContent(table: HTMLTableElement, fonts: Fonts): Content {
  const head = [...(table.tHead?.rows[0]?.cells ?? [])];
  const body = [...(table.tBodies[0]?.rows ?? [])].map((r) => [...r.cells]);
  const end = head.map((cell) => cell.hasAttribute("data-end"));
  // Numbers and ids can't wrap, so each column's widest are always among them.
  const unwrapped = (cell: HTMLElement): number => {
    if (!cell.hasAttribute("data-whole")) return 0;
    const text = cell.textContent ?? "";
    return cell.hasAttribute("data-end")
      ? text.length
      : textWidth(text, fonts.body);
  };
  const sampled = sampleRows(
    body.map((cells) => [
      ...cells.map(unwrapped),
      ...cells.map((c) => c.textContent?.length ?? 0),
    ]),
  );
  return {
    fonts: fonts.body,
    head: head.map((cell) => readCell(cell, fonts, fonts.strong)),
    rows: sampled.map((i) =>
      body[i].map((cell, j) => readCell(cell, fonts, fonts.body, end[j])),
    ),
    end,
  };
}

function apply(
  table: HTMLTableElement,
  layout: TableLayout,
  column: number,
): void {
  const frame = table.parentElement!;
  const outer = frame.parentElement!;
  const cols = table.querySelector("colgroup")!;
  const total = layout.columns.reduce((a, b) => a + b, 0);
  const gutter = Math.max(0, layout.width - column) / 2;
  outer.style.marginInline = `${-gutter}px`;
  // Centred, a frame still gliding to its width grows on both sides alike.
  outer.style.justifyContent = layout.width >= column ? "center" : "start";
  frame.style.width = `${layout.width}px`;
  table.style.width = layout.scrolls ? `${total}px` : "100%";
  // Left alone otherwise: writing a custom property restyles every cell.
  if (layout.tightPad)
    table.style.setProperty("--cell-x", `${layout.tightPad}px`);
  else table.style.removeProperty("--cell-x");
  table.dataset.sized = "";
  frame.toggleAttribute("data-scrolls", layout.scrolls);
  table.toggleAttribute(
    "data-sticky",
    layout.scrolls && layout.columns[0] <= layout.width * STICKY_SHARE,
  );
  while (cols.children.length > layout.columns.length)
    cols.lastElementChild?.remove();
  while (cols.children.length < layout.columns.length)
    cols.append(document.createElement("col"));
  layout.columns.forEach((width, j) => {
    // Shares, so the columns follow the frame while it glides to its width.
    (cols.children[j] as HTMLElement).style.width = `${(width / total) * 100}%`;
  });
}

/** One mounted table and what it was last sized for. */
class SizedTable {
  private content: Content | null = null;
  /** Whether `content` is what the current widths were chosen for. */
  private placed = false;
  private key = "";
  private pane = 0;
  private header = "";
  private length = 0;
  private width = 0;

  constructor(readonly table: HTMLTableElement) {}

  contentChanged(): void {
    this.content = null;
  }

  fontsLoaded(): void {
    this.content = null;
    this.key = "";
  }

  /**
   * A chat bubble is as wide as its table, so it could never grow with the
   * window or the text. Lets go of the old width if either changed, and says
   * whether the room has to be read again.
   */
  letGo({ wide, pane, fonts }: Room): boolean {
    if (wide || this.width === 0) return false;
    if (pane === this.pane && this.content?.fonts === fonts.body) return false;
    this.pane = pane;
    this.placed = false;
    delete this.table.dataset.sized;
    this.table.removeAttribute("style");
    this.table.querySelector("colgroup")!.replaceChildren();
    this.table.parentElement!.style.width = "";
    return true;
  }

  measure(fonts: Fonts): void {
    if (this.content?.fonts === fonts.body) return;
    this.content = readContent(this.table, fonts);
    this.placed = false;
  }

  place({ column, pane, wide, fonts }: Room): void {
    const max = Math.max(
      column,
      wide ? Math.min(pane - 2 * ROOM_MARGIN, WIDEST) : 0,
    );
    const key = `${column} ${max} ${fonts.body}`;
    this.measure(fonts);
    if (this.placed && this.key === key) return;

    const { head, rows, end } = this.content!;
    if (head.length === 0) return;
    // The same table in the same space, with no less text: it is still being
    // written, or a cell was completed.
    const header = this.table.tHead?.textContent ?? "";
    const length = this.table.textContent?.length ?? 0;
    const growing =
      this.key === key && this.header === header && length >= this.length;
    const layout = layoutTable(head, rows, end, {
      column,
      max,
      min: growing ? this.width : undefined,
    });
    apply(this.table, layout, column);
    if (this.width === 0) this.glideFromNowOn();
    this.placed = true;
    Object.assign(this, { key, pane, header, length, width: layout.width });
  }

  /** The first size just appears; only later changes glide. */
  private glideFromNowOn(): void {
    const frame = this.table.parentElement!;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => frame.toggleAttribute("data-glides", true)),
    );
  }
}

const mounted = new Map<HTMLTableElement, SizedTable>();

/**
 * Reading a width after writing one makes the browser lay the page out again,
 * so every table is read before any is written.
 */
function placeAll(tables: Iterable<SizedTable> = mounted.values()): void {
  const read = (from: SizedTable[]) =>
    from.flatMap((sized) => {
      const room = readRoom(sized.table);
      return room ? [{ sized, room }] : [];
    });
  const seen = read([...tables]);
  const again = seen.filter(({ sized, room }) => sized.letGo(room));
  const kept = seen.filter((t) => !again.includes(t));
  const all = [...kept, ...read(again.map(({ sized }) => sized))];
  for (const { sized, room } of all) sized.measure(room.fonts);
  for (const { sized, room } of all) sized.place(room);
}

let sizes: ResizeObserver | null = null;
let cells: MutationObserver | null = null;

function startObserving() {
  sizes = new ResizeObserver(() => placeAll());
  // A reply still being written, or a file link that gains its buttons. Runs
  // before the next paint, once for all the tables one update touched.
  cells = new MutationObserver((records) => {
    const changed = new Set<SizedTable>();
    for (const { target } of records) {
      if (target instanceof HTMLTableColElement) continue;
      const element = target instanceof Element ? target : target.parentElement;
      const table = element?.closest("table");
      const sized = table && mounted.get(table);
      if (sized) changed.add(sized);
    }
    for (const sized of changed) sized.contentChanged();
    placeAll(changed);
  });
  document.fonts.addEventListener("loadingdone", () => {
    widthsByFont.clear();
    for (const sized of mounted.values()) sized.fontsLoaded();
    placeAll();
  });
  // The reading font is set there, and may change without moving anything.
  new MutationObserver(() => placeAll()).observe(document.documentElement, {
    attributeFilter: ["style"],
  });
}

/** Rooms of tables that appeared in the same commit as the one being sized. */
const roomsAhead = new WeakMap<HTMLTableElement, Room | null>();

function firstRoom(table: HTMLTableElement): Room | null {
  if (!roomsAhead.has(table)) {
    const added = [
      ...document.querySelectorAll<HTMLTableElement>(
        ".md-table:not([data-sized], [data-media])",
      ),
    ].filter((t) => !mounted.has(t));
    for (const t of added) roomsAhead.set(t, readRoom(t));
  }
  return roomsAhead.get(table) ?? readRoom(table);
}

function mount(table: HTMLTableElement): () => void {
  const room = firstRoom(table);
  const sized = new SizedTable(table);
  mounted.set(table, sized);
  if (room) sized.place(room);

  if (!sizes || !cells) startObserving();
  const outer = table.closest(".md-table-outer")!;
  const pane = table.closest("[data-table-room]");
  sizes!.observe(outer);
  if (pane) sizes!.observe(pane);
  cells!.observe(table, {
    childList: true,
    characterData: true,
    subtree: true,
    attributeFilter: ["data-end", "data-seam", "data-whole"],
  });
  return () => {
    mounted.delete(table);
    sizes!.unobserve(outer);
  };
}

/**
 * A markdown table whose columns are sized by what they hold (see
 * `table-layout.ts`). Sizes are written straight to the DOM before paint:
 * keeping them in state would render every table twice.
 */
export function MarkdownTable({
  className,
  children,
  ...p
}: ComponentPropsWithoutRef<"table"> & {
  node?: unknown;
  "data-media"?: string;
}) {
  delete p.node;
  const ref = useRef<HTMLTableElement>(null);
  const media = p["data-media"] !== undefined;

  useLayoutEffect(() => (media ? undefined : mount(ref.current!)), [media]);

  return (
    // Remounted when it gains or loses media, so no old widths stay behind.
    <div key={String(media)} className="md-table-outer my-3 flex">
      <div className="md-table-frame">
        <table ref={ref} className={cn("md-table", className)} {...p}>
          <colgroup />
          {children}
        </table>
      </div>
    </div>
  );
}
