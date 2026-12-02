import {
  ArrowUpDown,
  ListOrdered,
  Merge,
  Minus,
  PenLine,
  Plus,
  SquareFunction,
  TextCursorInput,
  WrapText,
  type LucideIcon,
} from "lucide-react";
import type {
  SemanticDiffOperation,
  SemanticReport,
} from "@/common/shared-types";

export type Side = "left" | "right";

type TextRange = {
  start: { line: number; character: number };
  end: { line: number; character: number };
};

interface KindMeta {
  label: string;
  icon: LucideIcon;
}

const KINDS: Record<string, KindMeta> = {
  moved: { label: "Moved", icon: ArrowUpDown },
  movedWithEdit: { label: "Moved & edited", icon: ArrowUpDown },
  renamed: { label: "Renamed", icon: TextCursorInput },
  reformatted: { label: "Reformatted", icon: WrapText },
  reordered: { label: "Reordered", icon: ListOrdered },
  extractedFunction: { label: "Extracted", icon: SquareFunction },
  inlinedFunction: { label: "Inlined", icon: Merge },
  edited: { label: "Edited", icon: PenLine },
  added: { label: "Added", icon: Plus },
  deleted: { label: "Deleted", icon: Minus },
};

export function kindMeta(type: string): KindMeta {
  return KINDS[type] ?? { label: type, icon: PenLine };
}

export type Weight = "read" | "skim";

/** The engine's own read/skim split, by operation index. */
export function weightOf(report: SemanticReport, index: number): Weight {
  return report.summary?.skim.includes(index) ? "skim" : "read";
}

export function sliceRange(text: string, r: TextRange): string {
  const lines = text.split("\n");
  if (r.start.line === r.end.line) {
    return (lines[r.start.line - 1] ?? "").slice(
      r.start.character,
      r.end.character,
    );
  }
  const out = [(lines[r.start.line - 1] ?? "").slice(r.start.character)];
  for (let l = r.start.line + 1; l < r.end.line; l++)
    out.push(lines[l - 1] ?? "");
  out.push((lines[r.end.line - 1] ?? "").slice(0, r.end.character));
  return out.join("\n");
}

export function rangeLabel(r: { start: number; end: number }): string {
  return r.start === r.end ? `L${r.start}` : `L${r.start}–${r.end}`;
}

export function textRangeLabel(r: TextRange): string {
  return `${r.start.line}:${r.start.character}–${r.end.line}:${r.end.character}`;
}

/** Where to land in the diff for an operation: its first new line, else its first old one. */
export function firstLine(
  op: SemanticDiffOperation,
): { side: Side; line: number } | null {
  const n = op.lines.new[0];
  if (n) return { side: "right", line: n.start };
  const o = op.lines.old[0];
  if (o) return { side: "left", line: o.start };
  return null;
}

export function lineRef(op: SemanticDiffOperation): string {
  const n = op.lines.new[0];
  if (n) return rangeLabel(n);
  const o = op.lines.old[0];
  return o ? `was ${rangeLabel(o)}` : "";
}

/** The code an operation is about: the first line of its root/body span. */
export function opSubject(
  op: SemanticDiffOperation,
  report: SemanticReport,
): string {
  const span =
    op.spans.find((s) => s.role === "root" || s.role === "body") ?? op.spans[0];
  const range = span?.new?.[0] ?? span?.old?.[0];
  if (!span || !range) return "";
  const text = span.new?.[0] ? report.newText : report.oldText;
  return sliceRange(text, range).split("\n")[0].trim();
}

/** For a rename: the old and new names, read off its paired focus span. */
export function renamePair(
  op: SemanticDiffOperation,
  report: SemanticReport,
): { from: string; to: string } | null {
  const span = op.spans.find((s) => s.old?.length && s.new?.length);
  if (!span?.old?.[0] || !span.new?.[0]) return null;
  return {
    from: sliceRange(report.oldText, span.old[0]),
    to: sliceRange(report.newText, span.new[0]),
  };
}

export function opCaption(
  op: SemanticDiffOperation,
  report: SemanticReport,
): string {
  if (op.type === "renamed") {
    const pair = renamePair(op, report);
    if (pair) return `${pair.from} → ${pair.to}`;
  }
  return opSubject(op, report);
}
