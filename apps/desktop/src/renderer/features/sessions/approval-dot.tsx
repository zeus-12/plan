import { cn } from "@plan/shared/lib/utils";

/**
 * "This session is waiting on you" indicator — a small amber dot. Amber (not
 * the app accent) because it's an alert that needs to read as distinct from
 * selection/working states at a glance.
 *
 * Used wherever a target can be waiting on an approval/plan/question menu: the
 * session list, and rolled up onto sidebar project / worktree / group rows.
 */
export function ApprovalDot({ className }: { className?: string }) {
  return (
    <span
      className={cn("h-2 w-2 shrink-0 rounded-full bg-amber-500", className)}
      title="Waiting on your input"
      aria-label="Waiting on your input"
    />
  );
}
