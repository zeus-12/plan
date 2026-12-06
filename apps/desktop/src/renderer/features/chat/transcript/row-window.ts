import { useCallback, useEffect, useRef, useState } from "react";
import {
  MOUNT_BATCH,
  extendMount,
  fitMount,
  openMount,
  rowInSpacer,
} from "./row-mount";

/** Rows within this many viewports of the visible box render their content. */
const RENDER_MARGIN = 1.5;
/** A row keeps its content until it is this far out, so a small oscillating
 *  scroll can't thrash the rows at the edge of the window. */
const KEEP_MARGIN = 3;
/** Height reserved for a row nobody has measured yet. */
const SEED_ROW_HEIGHT = 152;
/** Gap left above a row jumped to, matching the row's own scroll margin. */
const JUMP_MARGIN = 12;
/** How many frames a jump keeps re-pinning while heights settle. */
const JUMP_SETTLE_FRAMES = 12;

export interface RowWindow {
  /** True when this row should render its content. */
  shows: (i: number) => boolean;
  /** Style for a row that doesn't: holds its place and nothing else. */
  reserve: (i: number) => { height: string };
  /** Re-pick the window against the current layout, before the next paint. */
  sync: () => void;
  /** Same, coalesced into the next frame. */
  schedule: () => void;
  /** Put this message's top `at` px below the viewport's top (near the top by
   *  default) and keep it there while the rows around it render and settle. */
  scrollToRow: (uuid: string, at?: number) => void;
  /** First row in the DOM. The rows above it aren't mounted: one spacer, as
   *  tall as their `heightOf`, holds their place. */
  mountStart: number;
  /** The height a row holds while it renders nothing. */
  heightOf: (i: number) => number;
  /** The current `mountStart`, for code running outside render. */
  mounted: () => number;
  /** Whether this message's row is in the DOM. A row above the mounted ones
   *  gets mounted, and this returns false until it is. */
  mountRow: (uuid: string) => boolean;
  /** The row at the top of the viewport, mounted or not. */
  rowAtTop: () => number;
}

export interface RowMount {
  /** Row the transcript opens at; it and the rows below it start mounted. */
  initial: number;
  /** Rows that take no space unless rendered (the folded rows of a run). */
  empty: (i: number) => boolean;
}

/** How the window shares the scroll position with the transcript that owns it. */
export interface ScrollPin {
  /** Whether the reader is following the newest message. The owner decides. */
  following: () => boolean;
  /** Whether the scroller is where the owner put it for this open; until then
   *  its offset says nothing about which rows the reader needs. */
  placed: () => boolean;
  /** Called with every offset the window writes, so the owner can tell its own
   *  moves from the reader's. */
  wrote: (top: number) => void;
}

/**
 * Renders only the rows near the viewport.
 *
 * Opening a chat used to build every row's content synchronously inside the
 * click handler: traced at 318ms of React for 887 rows, so ~640ms at 1,790.
 * `useDeferredValue` does not help, because it defers updates and this is a
 * mount.
 *
 * A row outside the window renders no children and holds its place with the
 * height it was last measured at, so the document keeps its shape and the
 * scroll position stays meaningful. Rows above the reader's reach aren't in
 * the DOM at all (~150ms of style at 4,500 rows): one spacer stands in.
 *
 * The window is found by binary search over real `offsetTop`. An estimated
 * coordinate system drifts from the real layout and then points the window at
 * the wrong rows, which shows up as a blank transcript.
 */
export function useRowWindow(
  scrollRef: React.RefObject<HTMLElement | null>,
  contentRef: React.RefObject<HTMLElement | null>,
  items: readonly object[],
  pin: ScrollPin,
  mount: RowMount,
): RowWindow {
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const emptyRef = useRef(mount.empty);
  emptyRef.current = mount.empty;
  // Mounted rows stay mounted, so the DOM is always a suffix of the transcript
  // and the spacer above it only ever shrinks.
  const [mountState, setMountState] = useState(() =>
    openMount(mount.initial, items.length),
  );
  const mountStart = fitMount(mountState, items.length);
  if (mountStart !== mountState) setMountState(mountStart);
  const mountRef = useRef(mountStart);
  mountRef.current = mountStart;
  const requestMount = useCallback((i: number) => {
    if (i < mountRef.current) setMountState((prev) => Math.min(prev, i));
  }, []);

  // Keyed on the message object: merge-session substitutes a new object when a
  // message changes and keeps the old one when it doesn't, so identity is an
  // exact cache key and a stale height can't survive an edit.
  const measured = useRef(new WeakMap<object, number>());
  // Once a row has been given a reserved height it keeps it until it is really
  // measured. The running estimate moves as rows are measured, and letting it
  // flow back into rows already on the page would resize every unvisited row at
  // once — at 1,750 rows a 5px shift moves the document 8,750px, with nothing to
  // compensate it. A reservation is a commitment.
  const reserved = useRef(new WeakMap<object, number>());
  const estimate = useRef(SEED_ROW_HEIGHT);
  const layoutKey = useRef("");
  const anchor = useRef<{
    index: number;
    offset: number;
    at: number;
  } | null>(null);
  const jump = useRef<{ uuid: string; at: number; frames: number } | null>(
    null,
  );
  const rafRef = useRef(0);
  const inPass = useRef(false);
  const [range, setRange] = useState({ start: 0, end: -1 });
  const rangeRef = useRef(range);
  rangeRef.current = range;

  const heightOf = useCallback((i: number) => {
    const item = itemsRef.current[i];
    const known = measured.current.get(item);
    if (known !== undefined) return known;
    const held = reserved.current.get(item);
    if (held !== undefined) return held;
    reserved.current.set(item, estimate.current);
    return estimate.current;
  }, []);
  const space = useCallback(
    (i: number) => (emptyRef.current(i) ? 0 : heightOf(i)),
    [heightOf],
  );

  // `onFrame` spends a jump's settle budget, which counts frames, not passes.
  const pass = useCallback(
    (onFrame: boolean) => {
      const el = scrollRef.current;
      const content = contentRef.current;
      if (!el || !content || !el.checkVisibility() || inPass.current) return;
      inPass.current = true;
      try {
        const rows = content.querySelectorAll<HTMLElement>("[data-msg-row]");
        const list = itemsRef.current;
        const off = Math.min(mountRef.current, list.length);
        const n = Math.min(off + rows.length, list.length);
        if (n <= off) {
          if (off > 0) requestMount(fitMount(off, off));
          return;
        }
        const rowEl = (i: number) => rows[i - off];

        // Width and prose size change every row's height at once, so every
        // measurement taken under the old layout is worthless.
        const key = `${el.clientWidth}|${getComputedStyle(
          document.documentElement,
        ).getPropertyValue("--prose-size")}`;
        if (layoutKey.current !== key) {
          layoutKey.current = key;
          measured.current = new WeakMap();
          reserved.current = new WeakMap();
          estimate.current = SEED_ROW_HEIGHT;
        }

        const vh = el.clientHeight;
        const base = content.offsetTop;
        const paneTop = el.getBoundingClientRect().top;
        /** Where a row sits relative to the visible box, to sub-pixel accuracy.
         *  offsetTop is rounded to whole pixels, and a 1px error here is a visible
         *  jolt when everything on the page resizes at once. */
        const rowTop = (row: HTMLElement) =>
          row.getBoundingClientRect().top - paneTop;
        /** First row whose bottom edge is past `y`, in content coordinates. */
        const rowAt = (y: number) => {
          let lo = off;
          let hi = n - 1;
          let ans = n - 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const row = rowEl(mid);
            if (row.offsetTop - base + row.offsetHeight > y) {
              ans = mid;
              hi = mid - 1;
            } else lo = mid + 1;
          }
          return ans;
        };

        // A jump owns the scroll position outright. The target sits at an
        // estimated offset until the rows around it render, so re-pin it every
        // frame until those heights are real — one writer, converging, instead of
        // a smooth scroll racing the window.
        const goto = jump.current;
        if (goto) {
          const row = content.querySelector<HTMLElement>(
            `[data-msg-row="${CSS.escape(goto.uuid)}"]`,
          );
          if (row) {
            el.scrollTop = row.offsetTop - base - goto.at;
            pinRef.current.wrote(el.scrollTop);
          }
          anchor.current = null;
          if (row) {
            if (onFrame && --goto.frames <= 0) jump.current = null;
          } else {
            const idx = list.findIndex(
              (m) => (m as { uuid?: string }).uuid === goto.uuid,
            );
            if (idx >= 0 && idx < off) requestMount(idx);
            else jump.current = null;
          }
        }

        // Put the reader back where they were. Rows that just gained content are
        // rarely the height they reserved, and every row above the viewport that
        // changes moves the page under them. Restoring one known row is exact
        // whatever changed, and does not depend on catching every row.
        const hold = goto ? null : anchor.current;
        anchor.current = null;
        if (hold && hold.index >= off && hold.index < n) {
          // Carry any scrolling done by someone else since the anchor was taken —
          // a wheel, the restore-to-bottom on open, the overview rail. Without
          // this the anchor undoes their move and a chat opens at the top.
          //
          // But when the document shrinks the browser clamps scrollTop to the new
          // maximum, and that is layout, not intent. Counting it as a deliberate
          // move carries the whole collapse into the restore and lands the reader
          // thousands of px away — which is what opening find used to do.
          const clampLoss = Math.max(
            0,
            hold.at - (el.scrollHeight - el.clientHeight),
          );
          const moved = el.scrollTop - hold.at + clampLoss;
          // Measuring rows moves "the bottom". Only the owner knows whether the
          // reader is following it: an anchor taken before the open restored to
          // the bottom would otherwise hold a row and strand them above it.
          const raw = pinRef.current.following()
            ? el.scrollHeight - el.clientHeight
            : el.scrollTop + (rowTop(rowEl(hold.index)) - hold.offset + moved);
          // Snap to the device pixel grid. The compositor snaps scrollTop anyway,
          // so an unsnapped target can never be reached and the correction
          // re-fires every frame, leaving a permanent half-pixel offset.
          const dpr = window.devicePixelRatio || 1;
          const want = Math.round(raw * dpr) / dpr;
          if (Math.abs(el.scrollTop - want) > 0.05) {
            el.scrollTop = want;
            pinRef.current.wrote(el.scrollTop);
          }
        }
        const top = el.scrollTop;

        let changed = false;
        const prev = rangeRef.current;
        const measureRow = (i: number) => {
          const h = rowEl(i).offsetHeight;
          if (h <= 0) return;
          const was = measured.current.get(list[i]);
          if (was !== undefined && Math.abs(was - h) <= 0.5) return;
          measured.current.set(list[i], h);
          changed = true;
        };
        for (
          let i = Math.max(prev.start, off);
          i <= Math.min(prev.end, n - 1);
          i++
        )
          measureRow(i);
        if (changed) {
          // Mean, not median. This estimate reserves height for rows nobody has
          // visited and the document height is their SUM, so only the mean keeps
          // that sum unbiased — tool rows are ~33px against ~150px of prose.
          let sum = 0;
          let count = 0;
          for (let i = off; i < n; i++) {
            const h = measured.current.get(list[i]);
            if (h !== undefined) {
              sum += h;
              count++;
            }
          }
          if (count > 0) estimate.current = sum / count;
        }
        const first = rowAt(top - RENDER_MARGIN * vh);
        const last = rowAt(top + vh + RENDER_MARGIN * vh);
        const keepFirst = rowAt(top - KEEP_MARGIN * vh);
        const keepLast = rowAt(top + vh + KEEP_MARGIN * vh);
        const start = Math.min(first, Math.max(prev.start, keepFirst));
        const end = Math.max(last, Math.min(prev.end, keepLast));
        // Nearing the spacer: mount the rows it stands for. It shrinks by exactly
        // what they reserve, so nothing on screen moves.
        if (off > 0 && pinRef.current.placed()) {
          requestMount(
            extendMount(
              off,
              rowEl(off).offsetTop - base,
              top - KEEP_MARGIN * vh,
              MOUNT_BATCH * vh,
              space,
            ),
          );
        }
        // One more pass after a jump's last frame takes the anchor, so heights
        // that settle above the target afterwards are compensated.
        if (goto) schedule.current();
        // Remember where the reader is, every pass. Anything that changes a row's
        // height before the next pass — the window moving, shiki resolving, find
        // unfolding every run — is then undone against this. When nothing moved,
        // the restore above computes the same offset and writes nothing.
        if (!goto) {
          const at = rowAt(top);
          anchor.current = {
            index: at,
            offset: rowTop(rowEl(at)),
            at: top,
          };
        }
        if (start !== prev.start || end !== prev.end) {
          setRange({ start, end });
        }
      } finally {
        inPass.current = false;
      }
    },
    [scrollRef, contentRef, space, requestMount],
  );
  const sync = useCallback(() => pass(false), [pass]);

  const schedule = useRef<() => void>(() => {});
  schedule.current = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      pass(true);
    });
  }, [pass]);
  const scheduleStable = useCallback(() => schedule.current(), []);

  const scrollToRow = useCallback((uuid: string, at = JUMP_MARGIN) => {
    jump.current = { uuid, at, frames: JUMP_SETTLE_FRAMES };
    schedule.current();
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.addEventListener("scroll", scheduleStable, { passive: true });
    return () => {
      el.removeEventListener("scroll", scheduleStable);
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [scrollRef, scheduleStable]);

  const shows = useCallback(
    (i: number) => i >= range.start && i <= range.end,
    [range.start, range.end],
  );
  const reserve = useCallback(
    (i: number) => ({ height: `${heightOf(i)}px` }),
    [heightOf],
  );

  const mounted = useCallback(() => mountRef.current, []);
  const mountRow = useCallback(
    (uuid: string) => {
      const idx = itemsRef.current.findIndex(
        (m) => (m as { uuid?: string }).uuid === uuid,
      );
      if (idx < 0 || idx >= mountRef.current) return true;
      requestMount(idx);
      return false;
    },
    [requestMount],
  );

  const rowAtTop = useCallback(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    const off = mountRef.current;
    if (!el || !content) return off;
    const rows = content.querySelectorAll<HTMLElement>("[data-msg-row]");
    const base = content.offsetTop;
    const top = el.scrollTop;
    if (off > 0 && rows.length > 0 && top < rows[0].offsetTop - base)
      return rowInSpacer(top, off, space);
    let lo = 0;
    let hi = rows.length - 1;
    let ans = Math.max(0, rows.length - 1);
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].offsetTop - base + rows[mid].offsetHeight > top) {
        ans = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    return off + ans;
  }, [scrollRef, contentRef, space]);

  return {
    rowAtTop,
    shows,
    reserve,
    sync,
    schedule: scheduleStable,
    scrollToRow,
    mountStart,
    heightOf,
    mounted,
    mountRow,
  };
}
