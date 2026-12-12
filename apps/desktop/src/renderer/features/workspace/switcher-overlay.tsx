import { useEffect, useRef } from "react";
import { GitBranch } from "lucide-react";
import { cn } from "@plan/shared/lib/utils";
import {
  useChatWorking,
  useWorkingEncodedSet,
} from "@/renderer/features/sessions/session-activity-store";
import {
  useApprovalEncodedSet,
  useSessionNeedsApproval,
} from "@/renderer/features/sessions/session-approval-store";
import {
  useSessionHasUnread,
  useUnreadEncodedSet,
} from "@/renderer/features/sessions/unread-response-store";
import { StatusDots } from "@/renderer/features/sessions/status-dots";
import { switcherCommit, switcherHover } from "./use-tab-switcher";

export type SwitcherStatus = { chatId: string } | { encoded: string };

export interface SwitcherItem {
  key: string;
  label: string;
  sub?: string;
  /** Render a labeled separator above this row (groups the list visually). */
  divider?: boolean;
  /** Caption shown in the separator, e.g. "Recent chats". */
  dividerLabel?: string;
  /** A worktree row gets a branch glyph, distinguishing it from a project. */
  worktree?: boolean;
  /** Whose live status dots to show at the row's right end. */
  status?: SwitcherStatus;
}

interface Props {
  title: string;
  items: SwitcherItem[];
  /** Highlighted index. */
  index: number;
}

/**
 * Centered Ctrl+Tab switcher modal. The cycling and commit lifecycle live in
 * useTabSwitcher; this shows the list, keeps the highlighted row scrolled into
 * view, and feeds mouse hover/click back into the switcher (hover moves the
 * highlight, click commits).
 */
export function SwitcherOverlay({ title, items, index }: Props) {
  const activeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [index]);

  return (
    // The modal is open while Ctrl is held, and on macOS Ctrl+click is the
    // context-menu gesture (which suppresses `click`) — so rows commit on
    // mousedown and the contextmenu event is swallowed here.
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="flex max-h-[70vh] w-[min(420px,80vw)] flex-col overflow-hidden rounded-xl border border-[var(--popover-border)] bg-[var(--popover-bg)] shadow-2xl">
        <div className="shrink-0 border-b border-[var(--border)] px-4 py-2.5 font-[family-name:var(--font-mono)] text-[10px] uppercase tracking-wider text-[var(--text-tertiary)]">
          {title}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {items.map((item, i) => {
            const active = i === index;
            return (
              <div key={item.key}>
                {item.divider && (
                  <div className="my-1.5 flex items-center gap-2 px-1.5">
                    {item.dividerLabel && (
                      <span className="shrink-0 font-[family-name:var(--font-mono)] text-[9px] uppercase tracking-wider text-[var(--text-tertiary)]">
                        {item.dividerLabel}
                      </span>
                    )}
                    <div className="h-px flex-1 bg-[var(--border-strong)]" />
                  </div>
                )}
                <div
                  ref={active ? activeRef : undefined}
                  // mousemove, not mouseenter: keyboard steps scroll the list,
                  // and a row sliding under a stationary pointer must not
                  // steal the highlight.
                  onMouseMove={() => switcherHover(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    switcherCommit(i);
                  }}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 transition-colors",
                    active ? "bg-[var(--accent)]" : "bg-transparent",
                  )}
                >
                  {item.worktree && (
                    <GitBranch
                      className={cn(
                        "size-3 shrink-0",
                        active
                          ? "text-[var(--bg)] opacity-70"
                          : "text-[var(--text-tertiary)]",
                      )}
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={cn(
                        "truncate font-[family-name:var(--font-mono)] text-[12px]",
                        active ? "text-[var(--bg)]" : "text-[var(--text)]",
                      )}
                    >
                      {item.label}
                    </span>
                    {item.sub && (
                      <span
                        className={cn(
                          "truncate font-[family-name:var(--font-mono)] text-[10px]",
                          active
                            ? "text-[var(--bg)] opacity-70"
                            : "text-[var(--text-tertiary)]",
                        )}
                      >
                        {item.sub}
                      </span>
                    )}
                  </div>
                  {item.status &&
                    ("chatId" in item.status ? (
                      <ChatStatus id={item.status.chatId} />
                    ) : (
                      <LocationStatus encoded={item.status.encoded} />
                    ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ChatStatus({ id }: { id: string }) {
  const approval = useSessionNeedsApproval(id);
  const unread = useSessionHasUnread(id);
  const working = useChatWorking(id);
  // Same precedence as a sidebar chat row: a parked menu still repaints, so
  // working reads true too, but only "waiting on you" is actionable.
  return (
    <StatusDots
      approval={approval}
      unread={unread}
      working={working && !approval}
    />
  );
}

function LocationStatus({ encoded }: { encoded: string }) {
  const approval = useApprovalEncodedSet().has(encoded);
  const unread = useUnreadEncodedSet().has(encoded);
  const working = useWorkingEncodedSet().has(encoded);
  return <StatusDots approval={approval} unread={unread} working={working} />;
}
