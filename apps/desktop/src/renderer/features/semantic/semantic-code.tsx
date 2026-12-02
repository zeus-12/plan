import { useMemo, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import {
  highlightPerLine,
  languageFromPath,
  useActiveShikiTheme,
  useShikiReady,
  type SyntaxToken,
} from "@plan/shared/lib/syntax/highlight";
import { rangeLabel } from "./semantic-format";

export interface HighlightedFile {
  text: string[];
  tokens: SyntaxToken[][];
}

/** One file version, tokenized once and sliced by every excerpt that shows it. */
export function useHighlightedFile(
  text: string,
  path: string,
): HighlightedFile {
  const shikiReady = useShikiReady();
  const shikiTheme = useActiveShikiTheme();
  return useMemo(
    () => ({
      text: text.split("\n"),
      tokens: highlightPerLine(text, languageFromPath(path) ?? "plaintext"),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, path, shikiReady, shikiTheme],
  );
}

/** Character ranges to emphasise, per 1-based line: [start, end). */
export type LineMarks = Map<number, [number, number][]>;

/** Comment highlights per 1-based line; `id` is absent for the one being written. */
export type LineComments = Map<number, { s: number; e: number; id?: string }[]>;

function tokenStyle(t: SyntaxToken | undefined): CSSProperties | undefined {
  if (!t?.color) return undefined;
  return {
    "--shiki-color": t.color,
    fontStyle: t.italic ? "italic" : undefined,
    fontWeight: t.bold ? 600 : undefined,
  } as CSSProperties;
}

/** Splits a line at every token and mark boundary so both can apply to each piece. */
function renderLine(
  text: string,
  tokens: SyntaxToken[],
  marks: [number, number][],
  comments: { s: number; e: number; id?: string }[],
): ReactNode[] {
  const cuts = new Set([0, text.length]);
  for (const t of tokens) cuts.add(t.start).add(t.end);
  for (const [s, e] of marks)
    cuts.add(Math.max(0, s)).add(Math.min(text.length, e));
  for (const c of comments)
    cuts.add(Math.max(0, c.s)).add(Math.min(text.length, c.e));
  const points = [...cuts]
    .filter((p) => p >= 0 && p <= text.length)
    .sort((a, b) => a - b);
  const out: ReactNode[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const s = points[i];
    const e = points[i + 1];
    if (e <= s) continue;
    const token = tokens.find((t) => t.start <= s && t.end >= e);
    const marked = marks.some(([ms, me]) => ms <= s && me >= e);
    const comment = comments.find((c) => c.s <= s && c.e >= e);
    out.push(
      <span
        key={s}
        className={
          [
            token?.color ? "shiki-tok" : "",
            marked ? "semantic-mark" : "",
            comment
              ? comment.id
                ? "semantic-comment"
                : "semantic-comment-pending"
              : "",
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        style={tokenStyle(token)}
        data-ann-id={comment?.id}
      >
        {text.slice(s, e)}
      </span>,
    );
  }
  return out;
}

const MAX_EXCERPT_LINES = 14;
const NO_MARKS: [number, number][] = [];
const NO_COMMENTS: { s: number; e: number; id?: string }[] = [];

export function CodeExcerpt({
  file,
  start,
  end,
  marks,
  comments,
  tone,
  label,
  onOpen,
}: {
  file: HighlightedFile;
  start: number;
  end: number;
  marks?: LineMarks;
  comments?: LineComments;
  tone: "before" | "after";
  label: string;
  onOpen: () => void;
}) {
  const last = Math.min(end, start + MAX_EXCERPT_LINES - 1);
  const clipped = end - last;
  const rows = [];
  for (let n = start; n <= last; n++) rows.push(n);
  return (
    <div className="group/excerpt min-w-0 overflow-hidden rounded-md border border-[var(--border)]">
      <button
        onClick={onOpen}
        className="flex w-full items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-left font-[family-name:var(--font-mono)] text-[10.5px] text-[var(--text-tertiary)] transition-colors hover:text-[var(--text)]"
        title="Show in the diff"
      >
        <span>
          {label} · {rangeLabel({ start, end })}
        </span>
        <ArrowUpRight
          size={12}
          className="opacity-0 transition-opacity group-hover/excerpt:opacity-100"
        />
      </button>
      <div
        data-semantic-side={tone === "before" ? "left" : "right"}
        className={`semantic-code semantic-code--${tone} select-text [cursor:text] overflow-x-auto py-1 font-[family-name:var(--font-mono)] text-[12px] leading-[19px]`}
      >
        {rows.map((n) => (
          <div key={n} className="flex min-w-max whitespace-pre">
            <span className="w-11 shrink-0 select-none pr-3 text-right text-[var(--text-tertiary)]">
              {n}
            </span>
            <span className="pr-4" data-semantic-line={n}>
              {renderLine(
                file.text[n - 1] ?? "",
                file.tokens[n - 1] ?? [],
                marks?.get(n) ?? NO_MARKS,
                comments?.get(n) ?? NO_COMMENTS,
              )}
              {!file.text[n - 1] && <span data-semantic-pad> </span>}
            </span>
          </div>
        ))}
        {clipped > 0 && (
          <div className="pl-11 text-[11px] text-[var(--text-tertiary)]">
            {clipped} more line{clipped === 1 ? "" : "s"}
          </div>
        )}
      </div>
    </div>
  );
}
