import { useEffect, useSyncExternalStore } from "react";
import { createPersistedValue } from "@/renderer/lib/external-value";
import { useWorktreeRevision } from "@/renderer/features/worktrees/worktree-revision";
import type { SemanticReport } from "@/common/shared-types";

const enabledStore = createPersistedValue<boolean>(
  "plan.semanticDiffs",
  (raw) => (typeof raw === "boolean" ? raw : false),
);

export function useSemanticDiffsEnabled(): [boolean, (next: boolean) => void] {
  return [enabledStore.useValue(), enabledStore.set];
}

export interface SemanticEntry {
  report: SemanticReport | null;
  error: string | null;
  /** A request for the current revision is out and has not answered. */
  waiting: boolean;
  revision: number;
  prioritized: boolean;
}

const entries = new Map<string, SemanticEntry>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

function keyOf(
  encoded: string,
  subPath: string,
  path: string,
  staged: boolean,
): string {
  return `${encoded}|${subPath}|${path}|${staged ? "s" : "u"}`;
}

function request(
  key: string,
  encoded: string,
  subPath: string,
  path: string,
  staged: boolean,
  revision: number,
  priority: boolean,
): void {
  const prev = entries.get(key);
  const current = prev?.revision === revision;
  if (current && (!priority || prev.prioritized || !prev.waiting)) return;
  entries.set(key, {
    report: prev?.report ?? null,
    error: null,
    waiting: true,
    revision,
    prioritized: priority,
  });
  emit();
  window.electronAPI
    .getSemanticDiff(
      encoded,
      path,
      staged ? "staged" : "unstaged",
      subPath,
      priority,
    )
    .then(
      (report) => ({ report, error: null }),
      (err: unknown) => ({
        report: null,
        error: err instanceof Error ? err.message : String(err),
      }),
    )
    .then(({ report, error }) => {
      const cur = entries.get(key);
      if (!cur || cur.revision !== revision) return;
      entries.set(key, {
        ...cur,
        report: report ?? cur.report,
        error,
        waiting: false,
      });
      emit();
    });
}

/** `enabled: false` reads what is already known without asking for more.
 *  `priority` puts this file ahead of the others still waiting to be analysed. */
export function useSemanticReport(
  encoded: string,
  subPath: string,
  path: string,
  staged: boolean,
  { enabled = true, priority = false } = {},
): SemanticEntry | undefined {
  const revision = useWorktreeRevision(encoded);
  const key = keyOf(encoded, subPath, path, staged);
  useEffect(() => {
    if (enabled)
      request(key, encoded, subPath, path, staged, revision, priority);
  }, [key, encoded, subPath, path, staged, revision, enabled, priority]);
  return useSyncExternalStore(subscribe, () => entries.get(key));
}
