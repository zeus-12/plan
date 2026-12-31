import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ArrowUpDown } from "lucide-react";
import { cn } from "@plan/shared/lib/utils";
import {
  anchoredAnnotations,
  buildDiffLines,
  diffAnchorLines,
  diffAnchorSpans,
  diffOffsetAt,
  type DiffAnchorRange,
  type DiffLine,
} from "@plan/shared/lib/diff/diff";
import type { Annotation } from "@plan/shared/lib/comments/store";
import { useCommentSelection } from "@plan/shared/lib/comments/use-comment-selection";
import { CommentPopover } from "@plan/shared/components/comment-popover";
import {
  ancestorWithAttr,
  selectedOffsetsWithin,
} from "@plan/shared/lib/text/dom-text";
import { useProjectAnnotations } from "@/renderer/features/comments/annotation-store";
import { basename } from "@plan/shared/lib/path";
import { TextShimmer } from "@plan/shared/components/ui/text-shimmer";
import { FileIcon } from "@/renderer/components/file-icon";
import { Chevron } from "@/renderer/components/chevron";
import type {
  SemanticDiffOperation,
  SemanticReport,
} from "@/common/shared-types";
import { useSemanticReport } from "./semantic-store";
import {
  CodeExcerpt,
  useHighlightedFile,
  type HighlightedFile,
  type LineComments,
  type LineMarks,
} from "./semantic-code";
import {
  kindMeta,
  lineRef,
  opCaption,
  rangeLabel,
  sliceRange,
  textRangeLabel,
  weightOf,
  type Side,
} from "./semantic-format";

interface Props {
  /** A card to scroll to (`op:N` or `move:N`); `nonce` re-triggers the same one. */
  reveal: { target: string; nonce: number } | null;
  encoded: string;
  subPath: string;
  path: string;
  staged: boolean;
  /** Visible and focused: only then does it analyse, or take comments. */
  active: boolean;
  onRevealInDiff: (
    subPath: string,
    path: string,
    staged: boolean,
    side: Side,
    line: number,
  ) => void;
}

const mono = "font-[family-name:var(--font-mono)]";
const toolbarButton = cn(
  "rounded-md border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text)]",
  mono,
);

type Lines = { before: HighlightedFile; after: HighlightedFile };
type Marks = { before?: LineMarks; after?: LineMarks };

type TextRange = SemanticDiffOperation["spans"][number]["new"] extends
  | (infer R)[]
  | undefined
  ? R
  : never;

function addRange(marks: LineMarks, lines: string[], r: TextRange): void {
  for (let l = r.start.line; l <= r.end.line; l++) {
    const s = l === r.start.line ? r.start.character : 0;
    const e = l === r.end.line ? r.end.character : (lines[l - 1] ?? "").length;
    if (e <= s) continue;
    const list = marks.get(l) ?? [];
    list.push([s, e]);
    marks.set(l, list);
  }
}

/** The engine's focus spans: the exact text that changed inside an operation. */
function focusMarks(op: SemanticDiffOperation, lines: Lines): Marks {
  const before: LineMarks = new Map();
  const after: LineMarks = new Map();
  for (const span of op.spans) {
    if (span.role !== "focus") continue;
    for (const r of span.old ?? []) addRange(before, lines.before.text, r);
    for (const r of span.new ?? []) addRange(after, lines.after.text, r);
  }
  return { before, after };
}

function Disclosure({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex items-center gap-1.5 text-[10.5px] text-[var(--text-tertiary)] transition-colors hover:text-[var(--text)]",
          mono,
        )}
      >
        <Chevron open={open} size={9} />
        {label}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

function SectionTitle({ title, count }: { title: string; count: number }) {
  return (
    <div
      className={cn(
        "mb-3 mt-8 flex items-center gap-2 text-[10px] uppercase tracking-wider text-[var(--text-tertiary)]",
        mono,
      )}
    >
      <span>{title}</span>
      <span>{count}</span>
      <span className="h-px flex-1 bg-[var(--border)]" />
    </div>
  );
}

function SpansTable({
  op,
  report,
}: {
  op: SemanticDiffOperation;
  report: SemanticReport;
}) {
  return (
    <div className="overflow-x-auto">
      <table className={cn("w-full text-[11px]", mono)}>
        <thead className="text-left text-[var(--text-tertiary)]">
          <tr>
            <th className="py-1 pr-4 font-normal">Role</th>
            <th className="py-1 pr-4 font-normal">Relation</th>
            <th className="py-1 pr-4 font-normal">Before</th>
            <th className="py-1 font-normal">After</th>
          </tr>
        </thead>
        <tbody className="text-[var(--text-secondary)]">
          {op.spans.map((span, i) => (
            <tr key={i} className="border-t border-[var(--border)] align-top">
              <td className="py-1 pr-4">
                {span.role}
                {span.kind ? ` · ${span.kind}` : ""}
              </td>
              <td className="py-1 pr-4">{span.relation}</td>
              <td className="py-1 pr-4">
                {(span.old ?? []).map((r, j) => (
                  <div key={j} className="whitespace-pre-wrap">
                    <span className="text-[var(--text-tertiary)]">
                      {textRangeLabel(r)}
                    </span>{" "}
                    {sliceRange(report.oldText, r).slice(0, 120)}
                  </div>
                ))}
              </td>
              <td className="py-1">
                {(span.new ?? []).map((r, j) => (
                  <div key={j} className="whitespace-pre-wrap">
                    <span className="text-[var(--text-tertiary)]">
                      {textRangeLabel(r)}
                    </span>{" "}
                    {sliceRange(report.newText, r).slice(0, 120)}
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface CardData {
  target: string;
  icon: typeof ArrowUpDown;
  label: string;
  caption: string;
  where: string;
  before: { start: number; end: number }[];
  after: { start: number; end: number }[];
  marks?: Marks;
  op?: SemanticDiffOperation;
}

type SideComments = { left: LineComments; right: LineComments };

const ChangeCard = memo(function ChangeCard({
  card,
  lines,
  comments,
  report,
  reveal,
}: {
  card: CardData;
  lines: Lines;
  comments: SideComments;
  report: SemanticReport;
  reveal: (side: Side, line: number) => void;
}) {
  const { icon: Icon, op } = card;
  return (
    <div
      data-semantic-target={card.target}
      className="semantic-card mb-3 scroll-mt-4 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg)]"
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2">
        <Icon size={14} className="shrink-0 text-[var(--text-tertiary)]" />
        <span className="shrink-0 text-[12.5px] font-medium text-[var(--text)]">
          {card.label}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[11.5px] text-[var(--text-tertiary)]",
            mono,
          )}
          title={card.caption}
        >
          {card.caption}
        </span>
        <span
          className={cn(
            "shrink-0 text-[10.5px] text-[var(--text-tertiary)]",
            mono,
          )}
        >
          {card.where}
        </span>
      </div>
      <div className="grid gap-3 p-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))]">
        <div className="flex min-w-0 flex-col gap-2">
          {card.before.length === 0 ? (
            <EmptySide text="Not in the old file" />
          ) : (
            card.before.map((r, i) => (
              <CodeExcerpt
                key={i}
                file={lines.before}
                marks={card.marks?.before}
                comments={comments.left}
                start={r.start}
                end={r.end}
                tone="before"
                label="Before"
                onOpen={() => reveal("left", r.start)}
              />
            ))
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          {card.after.length === 0 ? (
            <EmptySide text="Not in the new file" />
          ) : (
            card.after.map((r, i) => (
              <CodeExcerpt
                key={i}
                file={lines.after}
                marks={card.marks?.after}
                comments={comments.right}
                start={r.start}
                end={r.end}
                tone="after"
                label="After"
                onOpen={() => reveal("right", r.start)}
              />
            ))
          )}
        </div>
      </div>
      {op && (
        <div className="px-3 pb-3">
          <Disclosure
            label={`${op.spans.length} span${op.spans.length === 1 ? "" : "s"}`}
          >
            <SpansTable op={op} report={report} />
          </Disclosure>
        </div>
      )}
    </div>
  );
});

function EmptySide({ text }: { text: string }) {
  return (
    <div
      className={cn(
        "flex min-h-[64px] items-center justify-center rounded-md border border-dashed border-[var(--border)] text-[11px] text-[var(--text-tertiary)]",
        mono,
      )}
    >
      {text}
    </div>
  );
}

function ReadSkimBar({ read, skim }: { read: number; skim: number }) {
  const total = read + skim;
  if (total === 0) return null;
  return (
    <div className="mt-4">
      <div className="flex h-1.5 overflow-hidden rounded-full bg-[var(--bg-surface-hover)]">
        <div
          className="bg-[var(--accent)]"
          style={{ width: `${(read / total) * 100}%` }}
        />
      </div>
      <div
        className={cn(
          "mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)]",
          mono,
        )}
      >
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-[var(--accent)]" />
          {read} changed line{read === 1 ? "" : "s"} to read
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-sm bg-[var(--bg-surface-hover)] ring-1 ring-[var(--border)]" />
          {skim} safe to skim
        </span>
      </div>
    </div>
  );
}

function KindChips({ report }: { report: SemanticReport }) {
  const counts = Object.entries(report.summary?.counts ?? {}).filter(
    ([, n]) => n,
  );
  if (counts.length === 0) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-1.5">
      {counts.map(([kind, n]) => {
        const meta = kindMeta(kind);
        const Icon = meta.icon;
        return (
          <span
            key={kind}
            className="flex items-center gap-1.5 rounded-md border border-[var(--border)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]"
          >
            <Icon size={12} className="text-[var(--text-tertiary)]" />
            {n} {meta.label.toLowerCase()}
          </span>
        );
      })}
    </div>
  );
}

const EngineDetails = memo(function EngineDetails({
  report,
}: {
  report: SemanticReport;
}) {
  return (
    <div className="mt-10 border-t border-[var(--border)] pt-4">
      <Disclosure label="Engine details">
        <div
          className={cn(
            "flex flex-col gap-4 text-[11px] text-[var(--text-secondary)]",
            mono,
          )}
        >
          <div>
            <div className="mb-1 text-[var(--text-tertiary)]">Passes</div>
            {report.diagnostics.map((d, i) => (
              <div key={i}>
                {d.pass} · {d.status} · {Math.round(d.ms)} ms
                {d.reason ? ` · ${d.reason}` : ""}
              </div>
            ))}
          </div>
          {report.folds.length > 0 && (
            <div>
              <div className="mb-1 text-[var(--text-tertiary)]">
                Folds (moved code collapsed to one row)
              </div>
              {report.folds.map((f, i) => (
                <div key={i}>
                  {rangeLabel(f.old)} · {f.counts.moved} moved ·{" "}
                  {f.counts.edited} edited · {f.counts.removed} removed
                </div>
              ))}
            </div>
          )}
          <Disclosure label="Engine patch">
            <pre className="overflow-x-auto rounded-md border border-[var(--border)] p-3">
              {report.patch}
            </pre>
          </Disclosure>
          <Disclosure label="Raw operations">
            <RawOperations report={report} />
          </Disclosure>
        </div>
      </Disclosure>
    </div>
  );
});

function RawOperations({ report }: { report: SemanticReport }) {
  return (
    <pre className="max-h-[480px] overflow-auto rounded-md border border-[var(--border)] p-3">
      {JSON.stringify(
        { operations: report.operations, folds: report.folds },
        null,
        2,
      )}
    </pre>
  );
}

function buildCards(report: SemanticReport, lines: Lines): CardData[] {
  if (report.operations.length === 0) {
    return report.lineMoves.map((m, i) => ({
      target: `move:${i}`,
      icon: ArrowUpDown,
      label: m.edited ? "Moved & edited" : "Moved",
      caption: `${rangeLabel(m.old)} → ${rangeLabel(m.new)}`,
      where: "",
      before: [m.old],
      after: [m.new],
    }));
  }
  return report.operations.map((op, i) => {
    const meta = kindMeta(op.type);
    return {
      target: `op:${i}`,
      icon: meta.icon,
      label: meta.label,
      caption: opCaption(op, report),
      where: lineRef(op),
      before: op.lines.old,
      after: op.lines.new,
      marks: focusMarks(op, lines),
      op,
    };
  });
}

interface Anchor extends DiffAnchorRange {
  startLine?: number;
  endLine?: number;
}

function commentsBySide(
  dLines: DiffLine[] | null,
  annotations: Annotation[],
  pending: Anchor | null,
): SideComments {
  const out: SideComments = { left: new Map(), right: new Map() };
  if (!dLines) return out;
  const add = (a: DiffAnchorRange, id?: string) => {
    for (const [line, [s, e]] of diffAnchorSpans(dLines, a)) {
      const list = out[a.side].get(line) ?? [];
      list.push({ s, e, id });
      out[a.side].set(line, list);
    }
  };
  for (const a of annotations) add(a, a.id);
  if (pending) add(pending);
  return out;
}

const NO_ANNOTATIONS: Annotation[] = [];

const Report = memo(function Report({
  report,
  encoded,
  subPath,
  path,
  staged,
  active,
  reveal,
}: {
  report: SemanticReport;
  encoded: string;
  subPath: string;
  path: string;
  staged: boolean;
  active: boolean;
  reveal: (side: Side, line: number) => void;
}) {
  const before = useHighlightedFile(report.oldText, path);
  const after = useHighlightedFile(report.newText, path);
  const lines = useMemo<Lines>(() => ({ before, after }), [before, after]);
  const cards = useMemo(() => buildCards(report, lines), [report, lines]);

  const {
    annotationsByFile,
    addFileAnnotation,
    updateFileAnnotation,
    removeFileAnnotation,
  } = useProjectAnnotations(encoded);
  const stored = annotationsByFile[path] ?? NO_ANNOTATIONS;

  // Same flat diff text the diff tab anchors to, so a comment shows in both.
  const diffLinesOf = useMemo(() => {
    let built: DiffLine[] | null = null;
    return () => (built ??= buildDiffLines(report.oldText, report.newText));
  }, [report]);
  const annotations = useMemo(
    () =>
      stored.length > 0 ? anchoredAnnotations(diffLinesOf(), stored) : stored,
    [stored, diffLinesOf],
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const resolve = useCallback(
    (range: Range) => {
      const root = rootRef.current;
      const sideEl = ancestorWithAttr(
        range.commonAncestorContainer,
        "data-semantic-side",
      );
      if (!root || !sideEl || !root.contains(sideEl)) return null;
      const side = sideEl.dataset.semanticSide as Side;
      let first: { line: number; col: number } | null = null;
      let last: { line: number; col: number } | null = null;
      for (const el of sideEl.querySelectorAll<HTMLElement>(
        "[data-semantic-line]",
      )) {
        const got = selectedOffsetsWithin(el, range, "data-semantic-pad");
        if (!got) continue;
        const line = Number(el.dataset.semanticLine);
        first ??= { line, col: got.start };
        last = { line, col: got.end };
      }
      if (!first || !last) return null;
      const dLines = diffLinesOf();
      const startOffset = diffOffsetAt(dLines, side, first.line, first.col);
      const endOffset = diffOffsetAt(dLines, side, last.line, last.col);
      if (startOffset == null || endOffset == null || endOffset <= startOffset)
        return null;
      const anchor: DiffAnchorRange = { startOffset, endOffset, side };
      const text = side === "left" ? lines.before.text : lines.after.text;
      const spans = diffAnchorSpans(dLines, anchor);
      const selectedText = [...spans]
        .map(([line, [s, e]]) => text[line - 1].slice(s, e))
        .join("\n");
      return {
        data: { ...anchor, ...diffAnchorLines(dLines, anchor) },
        selectedText,
      };
    },
    [diffLinesOf, lines],
  );

  const onCreate = useCallback(
    (data: Anchor, selectedText: string, comment: string) =>
      addFileAnnotation(path, {
        selectedText,
        startOffset: data.startOffset,
        endOffset: data.endOffset,
        comment,
        side: data.side,
        context: {
          filePath: path,
          startLine: data.startLine,
          endLine: data.endLine,
        },
        target: { kind: "diff", subPath, path, staged },
      }),
    [addFileAnnotation, path, subPath, staged],
  );

  const selection = useCommentSelection<Anchor>({
    enabled: active,
    resolve,
    onCreate,
  });
  const pending = selection.pending;

  const comments = useMemo(
    () =>
      commentsBySide(
        annotations.length > 0 || pending ? diffLinesOf() : null,
        annotations,
        pending?.data ?? null,
      ),
    [annotations, pending, diffLinesOf],
  );

  const [editing, setEditing] = useState<{
    annotation: Annotation;
    position: { top: number; left: number; anchorTop: number };
  } | null>(null);
  const onClick = (e: React.MouseEvent) => {
    const mark = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-ann-id]",
    );
    if (!mark || !window.getSelection()?.isCollapsed) return;
    const annotation = annotations.find((a) => a.id === mark.dataset.annId);
    if (!annotation) return;
    const r = mark.getBoundingClientRect();
    setEditing({
      annotation,
      position: { top: r.bottom + 8, left: r.left, anchorTop: r.top },
    });
  };

  const n = report.operations.length;
  const read = cards.filter((_, i) => n > 0 && weightOf(report, i) === "read");
  const skim = cards.filter((_, i) => n > 0 && weightOf(report, i) === "skim");
  const renderCard = (card: CardData) => (
    <ChangeCard
      key={card.target}
      card={card}
      lines={lines}
      comments={comments}
      report={report}
      reveal={reveal}
    />
  );

  return (
    <div ref={rootRef} onClick={onClick}>
      <div className="text-[20px] font-semibold tracking-[-0.01em] text-[var(--text)]">
        {n > 0
          ? `${n} change${n === 1 ? "" : "s"}`
          : report.lineMoves.length > 0
            ? `${report.lineMoves.length} moved block${report.lineMoves.length === 1 ? "" : "s"}`
            : "Nothing semantic"}
      </div>
      {!report.language && (
        <div className="mt-1 text-[12px] text-[var(--text-tertiary)]">
          No grammar for this file type, so only moved blocks are shown.
        </div>
      )}
      {report.summary && (
        <ReadSkimBar
          read={report.summary.lines.read}
          skim={report.summary.lines.skim}
        />
      )}
      <KindChips report={report} />

      {read.length > 0 && (
        <>
          <SectionTitle title="To read" count={read.length} />
          {read.map(renderCard)}
        </>
      )}
      {skim.length > 0 && (
        <>
          <SectionTitle title="Safe to skim" count={skim.length} />
          {skim.map(renderCard)}
        </>
      )}
      {n === 0 && cards.length > 0 && (
        <>
          <SectionTitle title="Moved blocks" count={cards.length} />
          {cards.map(renderCard)}
        </>
      )}
      <EngineDetails report={report} />

      {pending &&
        createPortal(
          <CommentPopover
            position={pending.position}
            selectedText={pending.selectedText}
            context={{
              kind: "diff",
              side: pending.data.side,
              filePath: path,
              startLine: pending.data.startLine,
              endLine: pending.data.endLine,
            }}
            onSubmit={selection.submit}
            onClose={selection.cancel}
          />,
          document.body,
        )}
      {editing &&
        createPortal(
          <CommentPopover
            position={editing.position}
            selectedText={editing.annotation.selectedText}
            context={editing.annotation.context}
            initialComment={editing.annotation.comment}
            submitLabel="Save"
            onSubmit={(comment) => {
              updateFileAnnotation(path, editing.annotation.id, comment);
              setEditing(null);
            }}
            onClose={() => setEditing(null)}
            onDelete={() => {
              removeFileAnnotation(path, editing.annotation.id);
              setEditing(null);
            }}
          />,
          document.body,
        )}
    </div>
  );
});

export function SemanticView({
  encoded,
  subPath,
  path,
  staged,
  active,
  reveal: revealTarget,
  onRevealInDiff,
}: Props) {
  const entry = useSemanticReport(encoded, subPath, path, staged, {
    enabled: active,
    priority: true,
  });
  const report = entry?.report ?? null;
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingTarget = useRef<string | null>(null);
  const revealNonce = revealTarget?.nonce;
  useEffect(() => {
    pendingTarget.current = revealTarget?.target ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealNonce]);
  useEffect(() => {
    const target = pendingTarget.current;
    if (!target || !report) return;
    const card = scrollRef.current?.querySelector<HTMLElement>(
      `[data-semantic-target="${CSS.escape(target)}"]`,
    );
    if (!card) return;
    pendingTarget.current = null;
    // The tab may still be display:none this frame; animations don't start there.
    requestAnimationFrame(() => {
      card.scrollIntoView({ block: "start", behavior: "smooth" });
      card.classList.remove("semantic-flash");
      void card.offsetWidth;
      card.classList.add("semantic-flash");
      card.addEventListener(
        "animationend",
        () => card.classList.remove("semantic-flash"),
        { once: true },
      );
    });
  }, [revealNonce, report]);
  const reveal = useCallback(
    (side: Side, line: number) =>
      onRevealInDiff(subPath, path, staged, side, line),
    [onRevealInDiff, subPath, path, staged],
  );

  const meta = report
    ? [
        staged ? "staged" : "unstaged",
        report.language ?? "no grammar",
        `${report.oldLines} → ${report.newLines} lines`,
        `${report.ms} ms`,
      ].join(" · ")
    : staged
      ? "staged"
      : "unstaged";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[44px] shrink-0 items-center gap-3 border-b border-[var(--border)] px-4">
        <FileIcon name={basename(path)} />
        <span className={cn("truncate text-[12px] text-[var(--text)]", mono)}>
          {path}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-[11px] text-[var(--text-tertiary)]",
            mono,
          )}
        >
          {entry?.waiting ? (
            <TextShimmer duration={1.4}>
              {report ? `${meta} · updating` : "analyzing"}
            </TextShimmer>
          ) : (
            meta
          )}
        </span>
        <button onClick={() => reveal("right", 1)} className={toolbarButton}>
          Open diff
        </button>
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1120px] px-6 py-6">
          {entry?.error && (
            <div
              className={cn(
                "whitespace-pre-wrap rounded-md border border-[var(--border)] p-3 text-[11.5px] text-[var(--removed-text)]",
                mono,
              )}
            >
              {entry.error}
            </div>
          )}
          {report && (
            <Report
              report={report}
              encoded={encoded}
              subPath={subPath}
              path={path}
              staged={staged}
              active={active}
              reveal={reveal}
            />
          )}
        </div>
      </div>
    </div>
  );
}
