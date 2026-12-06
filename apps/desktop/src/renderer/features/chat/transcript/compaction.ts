import type { Compaction } from "@/common/shared-types";
import { formatPlanTime } from "./plan-versions";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

export function compactionMeta(c: Compaction, timestamp: string): string {
  return [
    c.preTokens !== null ? `${formatTokens(c.preTokens)} tokens` : "",
    formatPlanTime(timestamp),
  ]
    .filter((s) => s !== "")
    .join(" · ");
}
