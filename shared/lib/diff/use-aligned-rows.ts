import { useEffect, useLayoutEffect, useRef } from "react";

const columnWidth = (content: HTMLElement | null) =>
  content?.querySelector("[data-split-side]")?.clientWidth;

/**
 * Keeps the two halves of a split diff level.
 *
 * Each side is its own table, so a line that wraps to four rows of text on the
 * left does nothing to the two-row line beside it, and everything below drifts.
 * This gives both halves of a pair the height of the taller one.
 */
export function useAlignedRows(
  content: HTMLElement | null,
  /** Attribute carrying the row's key, the same on both sides. */
  rowAttr: string,
  /** Only wrapped lines can differ in height. */
  enabled: boolean,
  /** Everything besides width that can change how a row wraps. */
  layoutKey: readonly unknown[],
) {
  const alignedFor = useRef<readonly unknown[]>([]);

  const align = () => {
    const width = columnWidth(content);
    if (!content || !width) return;
    const now = [width, enabled, ...layoutKey];
    const stale = now.some((v, i) => v !== alignedFor.current[i]);
    alignedFor.current = now;

    const pairs = new Map<string, HTMLElement[]>();
    for (const table of content.querySelectorAll("table")) {
      const seen = new Set<string>();
      for (const row of table.querySelectorAll<HTMLElement>(`[${rowAttr}]`)) {
        const key = row.getAttribute(rowAttr)!;
        // Later rows under the same key are its comments, already level.
        if (seen.has(key)) continue;
        seen.add(key);
        if (stale) row.style.height = "";
        const pair = pairs.get(key);
        if (pair) pair.push(row);
        else pairs.set(key, [row]);
      }
    }
    if (!enabled) return;

    // Every read before any write, so the whole pass costs one layout.
    const targets: [HTMLElement[], number][] = [];
    for (const pair of pairs.values()) {
      if (pair.every((row) => row.style.height)) continue;
      const height = Math.max(
        ...pair.map((row) => row.getBoundingClientRect().height),
      );
      if (height > 0) targets.push([pair, height]);
    }
    for (const [pair, height] of targets)
      for (const row of pair) row.style.height = `${height}px`;
  };

  useLayoutEffect(align);

  const live = useRef(align);
  live.current = align;
  useEffect(() => {
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (columnWidth(content) !== alignedFor.current[0]) live.current();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [content]);
}
