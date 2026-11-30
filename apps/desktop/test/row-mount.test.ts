import { describe, expect, it } from "vitest";
import {
  OPEN_ROWS_ABOVE,
  extendMount,
  fitMount,
  openMount,
  rowInSpacer,
} from "@/renderer/features/chat/transcript/row-mount";

// Rows of 100px, every third one a folded row that takes no space.
const space = (i: number) => (i % 3 === 2 ? 0 : 100);
const sum = (from: number, to: number) => {
  let s = 0;
  for (let i = from; i < to; i++) s += space(i);
  return s;
};

describe("row mount", () => {
  it("opens with the target row and the rows just above it mounted", () => {
    expect(openMount(4999, 5000)).toBe(4999 - OPEN_ROWS_ABOVE);
    expect(openMount(1200, 5000)).toBe(1200 - OPEN_ROWS_ABOVE);
    expect(openMount(10, 5000)).toBe(0);
    expect(openMount(-1, 0)).toBe(0);
  });

  it("mounts a batch above once the reader nears the spacer", () => {
    const start = 4000;
    const spacerBottom = sum(0, start);
    // Well below the spacer: nothing to do.
    expect(
      extendMount(start, spacerBottom, spacerBottom + 10, 1600, space),
    ).toBe(start);
    // Reaching 500px into it: mount enough rows to cover that, plus the batch.
    const next = extendMount(
      start,
      spacerBottom,
      spacerBottom - 500,
      1600,
      space,
    );
    expect(sum(next, start)).toBeGreaterThanOrEqual(500 + 1600);
    expect(sum(next + 1, start)).toBeLessThan(500 + 1600);
    // Scrolled to the very top: everything mounts.
    expect(extendMount(start, spacerBottom, -2400, 1600, space)).toBe(0);
    expect(extendMount(0, 0, -2400, 1600, space)).toBe(0);
  });

  it("finds the row under a point inside the spacer", () => {
    expect(rowInSpacer(0, 4000, space)).toBe(0);
    expect(rowInSpacer(150, 4000, space)).toBe(1);
    // Row 2 takes no space, so 200px lands on row 3.
    expect(rowInSpacer(200, 4000, space)).toBe(3);
    expect(rowInSpacer(sum(0, 4000) + 50, 4000, space)).toBe(4000);
  });

  it("reopens at the end when the transcript shrinks under the mount", () => {
    expect(fitMount(4000, 5000)).toBe(4000);
    // Rewritten to 100 messages while 4,000 were above the mounted rows.
    expect(fitMount(4000, 100)).toBe(openMount(99, 100));
    expect(fitMount(4000, 100)).toBeLessThan(100);
    expect(fitMount(30, 30)).toBe(0);
    expect(fitMount(5, 0)).toBe(0);
  });
});
