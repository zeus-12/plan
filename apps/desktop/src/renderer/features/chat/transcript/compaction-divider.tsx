import { useState } from "react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { cn } from "@plan/shared/lib/utils";
import { Markdown } from "@plan/shared/components/markdown";
import type { Compaction } from "@/common/shared-types";
import { compactionMeta } from "./compaction";
import { toggleUnlessSelecting } from "./toggle-unless-selecting";

const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g;

function triggerTitle(c: Compaction): string | undefined {
  if (c.trigger === "auto") return "Compacted automatically";
  if (c.trigger === "manual") return "Compacted with /compact";
  return undefined;
}

export function CompactionDivider({
  compaction,
  timestamp,
  summary,
}: {
  compaction: Compaction;
  timestamp: string;
  summary: string;
}) {
  const [open, setOpen] = useState(false);
  const meta = compactionMeta(compaction, timestamp);
  const rule = cn(
    "h-px flex-1 transition-colors duration-200",
    open ? "bg-[var(--border-strong)]" : "bg-[var(--border)]",
  );
  return (
    <div className="my-3 w-full">
      <div className="flex items-center gap-3">
        <div className={rule} />
        <button
          onClick={toggleUnlessSelecting(() => setOpen((v) => !v))}
          aria-expanded={open}
          title={triggerTitle(compaction)}
          className="group/compact flex shrink-0 items-center gap-2 rounded-md px-1.5 py-1 text-[12px]"
        >
          <span className="relative size-3.5 text-[var(--text-tertiary)] transition-colors duration-200 group-hover/compact:text-[var(--text-secondary)]">
            <ChevronsDownUp
              size={14}
              aria-hidden
              className={cn(
                "absolute inset-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
                open ? "scale-75 opacity-0" : "scale-100 opacity-100",
              )}
            />
            <ChevronsUpDown
              size={14}
              aria-hidden
              className={cn(
                "absolute inset-0 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
                open ? "scale-100 opacity-100" : "scale-75 opacity-0",
              )}
            />
          </span>
          <span
            className={cn(
              "font-medium transition-colors duration-200 group-hover/compact:text-[var(--text)]",
              open ? "text-[var(--text)]" : "text-[var(--text-secondary)]",
            )}
          >
            Compacted
          </span>
          {meta && (
            <span className="font-[family-name:var(--font-mono)] text-[var(--text-tertiary)]">
              {meta}
            </span>
          )}
        </button>
        <div className={rule} />
      </div>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
        inert={!open}
        data-find-skip=""
        data-anno-skip=""
      >
        <div className="overflow-hidden">
          <div
            className={cn(
              "mt-2 select-text rounded-lg bg-[var(--bg-surface)] px-5 py-4 text-[13px] text-[var(--text-secondary)] transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
              open ? "translate-y-0 opacity-100" : "-translate-y-1 opacity-0",
            )}
          >
            <Markdown content={summary.replace(SYSTEM_REMINDER, "")} />
          </div>
        </div>
      </div>
    </div>
  );
}
