import { describe, expect, it } from "vitest";
import {
  buildDiffLines,
  diffAnchorLines,
  diffAnchorMatches,
  diffAnchorSpans,
  diffOffsetAt,
} from "@plan/shared/lib/diff/diff";

const oldText = ["alpha", "beta", "gamma", "delta"].join("\n");
const newText = ["alpha", "BETA", "gamma", "delta", "epsilon"].join("\n");

describe("diffOffsetAt / diffAnchorSpans", () => {
  const dLines = buildDiffLines(oldText, newText);

  it("round-trips a right-side selection across a changed line", () => {
    const start = diffOffsetAt(dLines, "right", 2, 1)!;
    const end = diffOffsetAt(dLines, "right", 3, 3)!;
    const anchor = {
      startOffset: start,
      endOffset: end,
      side: "right" as const,
    };
    expect([...diffAnchorSpans(dLines, anchor)]).toEqual([
      [2, [1, 4]],
      [3, [0, 3]],
    ]);
    expect(diffAnchorLines(dLines, anchor)).toEqual({
      startLine: 2,
      endLine: 3,
    });
    expect(diffAnchorMatches(dLines, anchor, "ETA\ngam")).toBe(true);
  });

  it("keeps left-side anchors on the old file's lines", () => {
    const start = diffOffsetAt(dLines, "left", 2, 0)!;
    const end = diffOffsetAt(dLines, "left", 2, 4)!;
    const anchor = {
      startOffset: start,
      endOffset: end,
      side: "left" as const,
    };
    expect([...diffAnchorSpans(dLines, anchor)]).toEqual([[2, [0, 4]]]);
    expect(diffAnchorMatches(dLines, anchor, "beta")).toBe(true);
  });

  it("returns null for a line the side doesn't have", () => {
    expect(diffOffsetAt(dLines, "left", 5, 0)).toBeNull();
    expect(diffOffsetAt(dLines, "right", 5, 99)).toBe(
      diffOffsetAt(dLines, "right", 5, 0)! + "epsilon".length,
    );
  });
});
