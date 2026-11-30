// Which rows of a transcript are in the DOM: always a suffix [start, length).
// Pure, so the arithmetic the row window relies on is testable without layout.

/** Rows mounted above the one a transcript opens at. The window mounts more as
 *  soon as it needs them; this only spares that extra pass on most opens. */
export const OPEN_ROWS_ABOVE = 60;
/** Viewports of older rows mounted at once when the reader nears the spacer,
 *  so scrolling up mounts a batch now and then. */
export const MOUNT_BATCH = 2;

export function openMount(openRow: number, length: number): number {
  return Math.max(0, Math.min(openRow, length - 1) - OPEN_ROWS_ABOVE);
}

// A transcript restated shorter than the mounted suffix's start would mount
// nothing; it reopens at its end instead.
export function fitMount(start: number, length: number): number {
  return start < length ? start : openMount(length - 1, length);
}

/** The start that covers the content above `need` (content px) when the spacer
 *  ends at `spacerBottom`, plus a batch of `batch` px. */
export function extendMount(
  start: number,
  spacerBottom: number,
  need: number,
  batch: number,
  space: (i: number) => number,
): number {
  if (start <= 0 || need >= spacerBottom) return start;
  let room = spacerBottom - need + batch;
  let i = start;
  while (i > 0 && room > 0) room -= space(--i);
  return i;
}

/** The row under content offset `y` inside the spacer, walking the same
 *  heights the spacer is the sum of. */
export function rowInSpacer(
  y: number,
  start: number,
  space: (i: number) => number,
): number {
  let acc = 0;
  for (let i = 0; i < start; i++) {
    acc += space(i);
    if (acc > y) return i;
  }
  return start;
}
