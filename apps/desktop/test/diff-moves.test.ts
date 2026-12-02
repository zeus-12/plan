import { describe, expect, it } from "vitest";
import {
  buildDiffLines,
  filterUnchangedLines,
  type DiffLine,
} from "@plan/shared/lib/diff/diff";

const fn = (name: string, body: string[]) => [
  `export function ${name}(items: Item[]) {`,
  ...body.map((l) => `  ${l}`),
  "}",
];

describe("moved code", () => {
  const helper = fn("computeTotals", [
    "const subtotal = items.reduce(sumPrices, 0);",
    "const taxed = applyTax(subtotal, region);",
    "return applyDiscount(taxed);",
  ]);
  const other = fn("renderCart", [
    "const rows = items.map(renderRow);",
    "const header = renderHeader(items.length);",
    "const footer = renderFooter(items);",
    "const empty = items.length === 0;",
    "if (empty) return renderEmptyState();",
    "return [header, ...rows, footer].join('');",
  ]);

  it("tags a moved block on both sides and points each end at the other", () => {
    const oldText = [...helper, "", ...other, ""].join("\n");
    const newText = [...other, "", ...helper, ""].join("\n");
    const lines = buildDiffLines(oldText, newText);
    const moved = lines.filter((l) => l.move);
    expect(moved.length).toBeGreaterThan(0);
    const removedFirst = moved.find(
      (l) => l.type === "remove" && l.move!.first,
    )!;
    const addedFirst = moved.find((l) => l.type === "add" && l.move!.first)!;
    expect(
      lines.find(
        (l) => l.type === "add" && l.newNum === removedFirst.move!.otherStart,
      ),
    ).toBeDefined();
    expect(
      lines.find(
        (l) => l.type === "remove" && l.oldNum === addedFirst.move!.otherStart,
      ),
    ).toBeDefined();
    expect(moved.every((l) => !l.move!.changed && !l.move!.blockEdited)).toBe(
      true,
    );
  });

  it("marks only the edited line of a block that moved and changed", () => {
    const edited = helper.map((l) => l.replace("region", "userRegion"));
    const oldText = [...helper, "", ...other, ""].join("\n");
    const newText = [...other, "", ...edited, ""].join("\n");
    const moved = buildDiffLines(oldText, newText).filter((l) => l.move);
    expect(moved.length).toBeGreaterThan(0);
    const changed = moved.filter((l) => l.move!.changed);
    expect(changed.map((l) => l.content.trim())).toEqual([
      "const taxed = applyTax(subtotal, region);",
      "const taxed = applyTax(subtotal, userRegion);",
    ]);
    expect(changed.every((l) => l.wordSegments?.some((s) => s.changed))).toBe(
      true,
    );
  });

  it("leaves a diff with no moves untouched", () => {
    const lines = buildDiffLines("a\nb\nc\n", "a\nB\nc\n");
    expect(lines.some((l) => l.move)).toBe(false);
  });
  it("points each chip at a line the other side shows as changed", () => {
    const setup = [
      "## Setup",
      "Install with pnpm and run the dev server.",
      "It proxies API calls to staging.",
    ];
    const release = [
      "## Release",
      "Tag the commit and push the tag.",
      "Check the changelog before tagging.",
    ];
    const oldText = [
      "# Notes",
      "",
      ...setup,
      "",
      ...release,
      "",
      "## FAQ",
      "",
    ].join("\n");
    const newText = [
      "# Notes",
      "",
      ...release,
      "",
      ...setup,
      "",
      "## FAQ",
      "",
    ].join("\n");
    const lines = buildDiffLines(oldText, newText);
    const firsts = lines.filter((l) => l.move?.first);
    expect(firsts.length).toBe(2);
    for (const l of firsts) {
      const wanted = l.type === "remove" ? "add" : "remove";
      const target = lines.find(
        (t) =>
          t.type === wanted &&
          (wanted === "add" ? t.newNum : t.oldNum) === l.move!.otherStart,
      );
      expect(target?.move).toBeDefined();
    }
  });
  describe("hide moved code", () => {
    const helper = fn("computeTotals", [
      "const subtotal = items.reduce(sumPrices, 0);",
      "const taxed = applyTax(subtotal, region);",
      "return applyDiscount(taxed);",
    ]);
    const other = fn("renderCart", [
      "const rows = items.map(renderRow);",
      "const header = renderHeader(items.length);",
      "const footer = renderFooter(items);",
      "const empty = items.length === 0;",
      "if (empty) return renderEmptyState();",
      "return [header, ...rows, footer].join('');",
    ]);
    const shown = (items: ReturnType<typeof filterUnchangedLines>) =>
      items.filter((i): i is DiffLine => i.type !== "separator");

    it("collapses unchanged moved lines into a 'moved' separator", () => {
      const lines = buildDiffLines(
        [...helper, "", ...other, ""].join("\n"),
        [...other, "", ...helper, ""].join("\n"),
      );
      const items = filterUnchangedLines(lines, 3, { hideMoved: true });
      expect(shown(items).some((l) => l.move && !l.move.changed)).toBe(false);
      const seps = items.filter((i) => i.type === "separator");
      expect(seps.some((s) => (s.movedCount ?? 0) > 0)).toBe(true);
      const hidden = seps.reduce((n, s) => n + s.hiddenCount, 0);
      expect(hidden + shown(items).length).toBe(lines.length);
    });

    it("keeps the lines that changed inside a moved block", () => {
      const edited = helper.map((l) => l.replace("region", "userRegion"));
      const lines = buildDiffLines(
        [...helper, "", ...other, ""].join("\n"),
        [...other, "", ...edited, ""].join("\n"),
      );
      const kept = shown(
        filterUnchangedLines(lines, 3, { hideMoved: true }),
      ).filter((l) => l.move);
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.every((l) => l.move!.changed)).toBe(true);
    });

    it("hides moves even when unchanged lines are shown", () => {
      const lines = buildDiffLines(
        [...helper, "", ...other, ""].join("\n"),
        [...other, "", ...helper, ""].join("\n"),
      );
      const items = filterUnchangedLines(lines, 3, {
        hideUnchanged: false,
        hideMoved: true,
      });
      expect(shown(items).some((l) => l.move && !l.move.changed)).toBe(false);
      expect(shown(items).some((l) => l.type === "context")).toBe(true);
    });
  });
});
