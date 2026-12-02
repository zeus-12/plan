import { useState } from "react";
import { ArrowUpDown, CircleAlert } from "lucide-react";
import { cn } from "@plan/shared/lib/utils";
import { basename, dirname } from "@plan/shared/lib/path";
import { TextShimmer } from "@plan/shared/components/ui/text-shimmer";
import type {
  FileEntry,
  RepoFileGroup,
} from "@/renderer/features/git/file-list";
import { FileIcon } from "@/renderer/components/file-icon";
import { Chevron } from "@/renderer/components/chevron";
import type { SemanticReport } from "@/common/shared-types";
import { useSemanticReport } from "./semantic-store";
import {
  kindMeta,
  lineRef,
  opCaption,
  rangeLabel,
  weightOf,
} from "./semantic-format";

interface Props {
  /** The panel is on screen; hidden, it shows what it has and asks for nothing. */
  active: boolean;
  encoded: string;
  groups: RepoFileGroup[];
  onOpenSemantic: (
    subPath: string,
    path: string,
    staged: boolean,
    target?: string,
  ) => void;
}

const mono = "font-[family-name:var(--font-mono)]";
const ROW_LIMIT = 12;

function OpRow({
  icon: Icon,
  label,
  caption,
  where,
  dim,
  onClick,
}: {
  icon: typeof ArrowUpDown;
  label: string;
  caption: string;
  where: string;
  dim: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={!onClick}
      title={caption}
      className={cn(
        "flex h-[26px] w-full min-w-0 items-center gap-2 pl-[34px] pr-3 text-left transition-colors hover:bg-[var(--bg-surface-hover)]",
        dim && "opacity-60 hover:opacity-100",
      )}
    >
      <Icon size={13} className="shrink-0 text-[var(--text-tertiary)]" />
      <span className="shrink-0 text-[11.5px] text-[var(--text-secondary)]">
        {label}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[11px] text-[var(--text-tertiary)]",
          mono,
        )}
      >
        {caption}
      </span>
      <span
        className={cn("shrink-0 text-[10px] text-[var(--text-tertiary)]", mono)}
      >
        {where}
      </span>
    </button>
  );
}

function summaryText(report: SemanticReport): string {
  if (report.operations.length > 0) {
    const n = report.operations.length;
    return `${n} change${n === 1 ? "" : "s"}`;
  }
  if (report.lineMoves.length > 0) {
    const n = report.lineMoves.length;
    return `${n} moved block${n === 1 ? "" : "s"}`;
  }
  return "nothing semantic";
}

function FileGroup({
  active,
  encoded,
  file,
  onOpenSemantic,
}: {
  active: boolean;
  encoded: string;
  file: FileEntry;
} & Pick<Props, "onOpenSemantic">) {
  const [expanded, setExpanded] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const entry = useSemanticReport(
    encoded,
    file.subPath,
    file.path,
    file.staged,
    { enabled: active },
  );
  const report = entry?.report ?? null;
  const name = basename(file.path);
  const dir = dirname(file.path);
  const open = (target?: string) =>
    onOpenSemantic(file.subPath, file.path, file.staged, target);
  const rows = !report
    ? []
    : report.operations.length > 0
      ? report.operations.map((op, i) => {
          const meta = kindMeta(op.type);
          return (
            <OpRow
              key={i}
              icon={meta.icon}
              label={meta.label}
              caption={opCaption(op, report)}
              where={lineRef(op)}
              dim={weightOf(report, i) === "skim"}
              onClick={() => open(`op:${i}`)}
            />
          );
        })
      : report.lineMoves.map((m, i) => (
          <OpRow
            key={`m${i}`}
            icon={ArrowUpDown}
            label={m.edited ? "Moved & edited" : "Moved"}
            caption={`${rangeLabel(m.old)} → ${rangeLabel(m.new)}`}
            where=""
            dim={!m.edited}
            onClick={() => open(`move:${i}`)}
          />
        ));

  return (
    <div className="border-b border-[var(--border)] py-1">
      <div className="group flex h-7 items-center pr-3 transition-colors hover:bg-[var(--bg-surface-hover)]">
        <button
          onClick={() => setExpanded((o) => !o)}
          aria-label={expanded ? "Collapse" : "Expand"}
          className="flex h-full w-[22px] shrink-0 items-center justify-end pr-1 text-[var(--text-tertiary)]"
        >
          <Chevron open={expanded} />
        </button>
        <button
          onClick={() => open()}
          title="Open the full report"
          className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
        >
          <FileIcon name={name} />
          <span
            className={cn(
              "shrink truncate text-[12px] text-[var(--text)]",
              mono,
            )}
          >
            {name}
          </span>
          {dir && (
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[10px] text-[var(--text-tertiary)]",
                mono,
              )}
            >
              {dir}
            </span>
          )}
        </button>
        <span
          className={cn(
            "shrink-0 pl-2 text-[10px] text-[var(--text-tertiary)]",
            mono,
          )}
        >
          {entry?.error ? (
            <CircleAlert size={12} className="text-[var(--removed-text)]" />
          ) : !report ? (
            <TextShimmer duration={1.4}>analyzing</TextShimmer>
          ) : entry?.waiting ? (
            <TextShimmer duration={1.4}>{summaryText(report)}</TextShimmer>
          ) : (
            summaryText(report)
          )}
        </span>
      </div>

      {expanded && entry?.error && (
        <div
          className={cn(
            "truncate pl-[34px] pr-3 text-[10.5px] text-[var(--removed-text)]",
            mono,
          )}
          title={entry.error}
        >
          {entry.error.split("\n")[0]}
        </div>
      )}

      {expanded && report && (
        <>
          {rows.slice(0, showAll ? rows.length : ROW_LIMIT)}
          {rows.length > ROW_LIMIT && (
            <button
              onClick={() => setShowAll((v) => !v)}
              className={cn(
                "flex h-[26px] w-full items-center pl-[55px] text-left text-[11px] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text)]",
                mono,
              )}
            >
              {showAll ? "Show fewer" : `${rows.length - ROW_LIMIT} more`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function SemanticPanel({
  active,
  encoded,
  groups,
  onOpenSemantic,
}: Props) {
  const files = groups.flatMap((g) => [...g.staged, ...g.unstaged]);
  if (files.length === 0) {
    return (
      <div
        className={cn(
          "flex flex-1 items-center justify-center text-[11px] text-[var(--text-tertiary)]",
          mono,
        )}
      >
        No changes
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className={cn(
          "flex h-[30px] shrink-0 items-center justify-between border-b border-[var(--border)] px-3 text-[10px] uppercase tracking-wider text-[var(--text-tertiary)]",
          mono,
        )}
      >
        <span>Semantic changes</span>
        <span>{files.length}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        {files.map((f) => (
          <FileGroup
            key={`${f.subPath}|${f.path}|${f.staged}`}
            active={active}
            encoded={encoded}
            file={f}
            onOpenSemantic={onOpenSemantic}
          />
        ))}
      </div>
    </div>
  );
}
