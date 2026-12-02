import { createTsDiffComputer } from "@vscode/diff/core";
import { diffArrays, diffWordsWithSpace } from "diff";
import type { DiffLine, WordSegment } from "./diff";

export interface DiffMove {
  /** The other side's moved lines that this diff shows as changed, in that side's numbering. */
  otherStart: number;
  otherEnd: number;
  /** First line of the block on this side — where the jump chip goes. */
  first: boolean;
  /** This line has no identical counterpart inside the moved block. */
  changed: boolean;
  /** Any line of the block changed on the way. */
  blockEdited: boolean;
}

export interface LineMove {
  old: { start: number; end: number };
  new: { start: number; end: number };
  edited: boolean;
}

const MOVE_TIME_BUDGET_MS = 1000;
const computer = createTsDiffComputer();

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineOfOffset(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Whole-line moves as VS Code's diff detects them, in 1-based inclusive lines. */
export function computeLineMoves(oldText: string, newText: string): LineMove[] {
  if (!oldText || !newText) return [];
  const result = computer.computeDiff(oldText, newText, {
    computeMoves: true,
    maxComputationTimeMs: MOVE_TIME_BUDGET_MS,
  });
  if (result.hitTimeout) return [];
  const oldStarts = lineStarts(oldText);
  const newStarts = lineStarts(newText);
  return result.moves.map((m) => {
    const o = m.range.original;
    const n = m.range.modified;
    return {
      old: {
        start: lineOfOffset(oldStarts, o.start),
        end: lineOfOffset(oldStarts, Math.max(o.start, o.endExclusive - 1)),
      },
      new: {
        start: lineOfOffset(newStarts, n.start),
        end: lineOfOffset(newStarts, Math.max(n.start, n.endExclusive - 1)),
      },
      edited: !m.innerEdit.isEmpty,
    };
  });
}

function segmentsFor(
  from: string,
  to: string,
): { removed: WordSegment[]; added: WordSegment[] } {
  const parts = diffWordsWithSpace(from, to);
  return {
    removed: parts
      .filter((c) => !c.added)
      .map((c) => ({ text: c.value, changed: !!c.removed })),
    added: parts
      .filter((c) => !c.removed)
      .map((c) => ({ text: c.value, changed: !!c.added })),
  };
}

/**
 * Tags removed/added diff lines that belong to a detected move. Inside a block,
 * lines are aligned with a real line diff of the two block texts, so word
 * highlights compare a moved line with its own counterpart rather than with
 * whatever happened to sit next to it in the file diff.
 */
export function annotateMoves(
  lines: DiffLine[],
  oldText: string,
  newText: string,
): void {
  const moves = computeLineMoves(oldText, newText);
  if (moves.length === 0) return;

  const removedByOld = new Map<number, DiffLine>();
  const addedByNew = new Map<number, DiffLine>();
  for (const l of lines) {
    if (l.type === "remove" && l.oldNum != null) removedByOld.set(l.oldNum, l);
    if (l.type === "add" && l.newNum != null) addedByNew.set(l.newNum, l);
  }

  for (const move of moves) {
    const oldBlock: DiffLine[] = [];
    for (let n = move.old.start; n <= move.old.end; n++) {
      const l = removedByOld.get(n);
      if (l) oldBlock.push(l);
    }
    const newBlock: DiffLine[] = [];
    for (let n = move.new.start; n <= move.new.end; n++) {
      const l = addedByNew.get(n);
      if (l) newBlock.push(l);
    }
    if (oldBlock.length === 0 || newBlock.length === 0) continue;

    const chunks = diffArrays(
      oldBlock.map((l) => l.content),
      newBlock.map((l) => l.content),
    );
    const changedOld = new Set<DiffLine>();
    const changedNew = new Set<DiffLine>();
    let oi = 0;
    let ni = 0;
    for (let c = 0; c < chunks.length; c++) {
      const chunk = chunks[c];
      const count = chunk.value.length;
      if (!chunk.added && !chunk.removed) {
        for (let k = 0; k < count; k++) {
          oldBlock[oi + k].wordSegments = undefined;
          newBlock[ni + k].wordSegments = undefined;
        }
        oi += count;
        ni += count;
        continue;
      }
      if (chunk.removed) {
        const next = chunks[c + 1];
        const addCount = next?.added ? next.value.length : 0;
        const pairs = Math.min(count, addCount);
        for (let k = 0; k < count; k++) {
          const from = oldBlock[oi + k];
          changedOld.add(from);
          if (k < pairs) {
            const to = newBlock[ni + k];
            const seg = segmentsFor(from.content, to.content);
            from.wordSegments = seg.removed;
            to.wordSegments = seg.added;
          } else {
            from.wordSegments = [{ text: from.content, changed: true }];
          }
        }
        for (let k = 0; k < addCount; k++) {
          const to = newBlock[ni + k];
          changedNew.add(to);
          if (k >= pairs)
            to.wordSegments = [{ text: to.content, changed: true }];
        }
        oi += count;
        ni += addCount;
        if (next?.added) c++;
        continue;
      }
      for (let k = 0; k < count; k++) {
        const to = newBlock[ni + k];
        changedNew.add(to);
        to.wordSegments = [{ text: to.content, changed: true }];
      }
      ni += count;
    }

    for (const set of [changedOld, changedNew]) {
      for (const l of set) {
        if (l.content.trim() === "") {
          set.delete(l);
          l.wordSegments = undefined;
        }
      }
    }
    const blockEdited = changedOld.size > 0 || changedNew.size > 0;
    oldBlock.forEach((l, i) => {
      l.move = {
        otherStart: newBlock[0].newNum!,
        otherEnd: newBlock[newBlock.length - 1].newNum!,
        first: i === 0,
        changed: changedOld.has(l),
        blockEdited,
      };
    });
    newBlock.forEach((l, i) => {
      l.move = {
        otherStart: oldBlock[0].oldNum!,
        otherEnd: oldBlock[oldBlock.length - 1].oldNum!,
        first: i === 0,
        changed: changedNew.has(l),
        blockEdited,
      };
    });
  }
}
