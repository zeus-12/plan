import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { lastSegment } from "@plan/shared/lib/path";
import type { ProjectEntry, WorktreeRecord } from "@/common/shared-types";
import { chatTerminalId } from "@/common/terminal-ids";
import { isNewSession } from "@/renderer/features/sessions/new-session-ids";
import { SwitcherOverlay } from "./switcher-overlay";
import { useTabSwitcher } from "./use-tab-switcher";
import {
  getMruScopeVersion,
  orderByMru,
  recordUse,
  subscribeMru,
} from "./mru-store";
import {
  getProjectTabs,
  useActiveTabId,
  useTabsVersion,
  type Tab,
} from "./tabs-store";
import { useCtrlTabAcrossChatsEnabled } from "./chat-switcher-setting";

const MRU_SCOPE = "chats";
const getMruVersion = () => getMruScopeVersion(MRU_SCOPE);

export interface ChatTarget {
  encoded: string;
  sessionId: string;
  projectEncoded: string;
  worktreeId: string | null;
}

export interface ChatLocation {
  encoded: string;
  projectEncoded: string;
  worktreeId: string | null;
  projectName: string;
  worktreeName: string | null;
}

export interface ChatSwitchItem extends ChatTarget {
  id: string;
  projectName: string;
  worktreeName: string | null;
}

export function chatLocations(
  projects: ProjectEntry[],
  worktreesByProject: Map<string, WorktreeRecord[]>,
): ChatLocation[] {
  return projects.flatMap((p) => {
    const projectName = lastSegment(p.cwd);
    return [
      {
        encoded: p.encoded,
        projectEncoded: p.encoded,
        worktreeId: null,
        projectName,
        worktreeName: null,
      },
      ...(worktreesByProject.get(p.encoded) ?? []).map((w) => ({
        encoded: w.encoded,
        projectEncoded: p.encoded,
        worktreeId: w.id,
        projectName,
        worktreeName: w.name,
      })),
    ];
  });
}

/** Every open chat tab in `locations`, in location then tab order. */
export function openChatTabs(
  locations: ChatLocation[],
  tabsOf: (encoded: string) => Tab[],
): ChatSwitchItem[] {
  return locations.flatMap((loc) =>
    tabsOf(loc.encoded).flatMap((t) =>
      t.kind === "chat"
        ? [
            {
              id: chatTerminalId(loc.encoded, t.sessionId),
              encoded: loc.encoded,
              sessionId: t.sessionId,
              projectEncoded: loc.projectEncoded,
              worktreeId: loc.worktreeId,
              projectName: loc.projectName,
              worktreeName: loc.worktreeName,
            },
          ]
        : [],
    ),
  );
}

type TitlesByEncoded = Map<string, Map<string, string | null>>;

async function fetchTitles(encodeds: string[]): Promise<TitlesByEncoded> {
  const entries = await Promise.all(
    encodeds.map(async (encoded) => {
      const list = await window.electronAPI.listSessions(encoded);
      return [
        encoded,
        new Map(list.map((s) => [s.sessionId, s.title])),
      ] as const;
    }),
  );
  return new Map(entries);
}

function titleOf(item: ChatSwitchItem, titles: TitlesByEncoded): string {
  return (
    titles.get(item.encoded)?.get(item.sessionId) ??
    (isNewSession(item.sessionId) ? "New chat" : "Chat")
  );
}

interface Props {
  projects: ProjectEntry[];
  worktreesByProject: Map<string, WorktreeRecord[]>;
  /** The worktree (or working copy) on screen. */
  currentEncoded: string | null;
  onNavigate: (t: ChatTarget) => void;
}

/** Ctrl+Tab across every open chat in every project and worktree, when enabled in Settings. */
export function ChatSwitcher({
  projects,
  worktreesByProject,
  currentEncoded,
  onNavigate,
}: Props) {
  const enabled = useCtrlTabAcrossChatsEnabled();
  const tabsVersion = useTabsVersion();
  const mruVersion = useSyncExternalStore(
    subscribeMru,
    getMruVersion,
    getMruVersion,
  );
  const activeTabId = useActiveTabId(currentEncoded);

  useEffect(() => {
    if (!currentEncoded || !activeTabId) return;
    const tab = getProjectTabs(currentEncoded).tabs.find(
      (t) => t.id === activeTabId,
    );
    if (tab?.kind === "chat")
      recordUse(MRU_SCOPE, chatTerminalId(currentEncoded, tab.sessionId));
  }, [currentEncoded, activeTabId]);

  const locations = useMemo(
    () => chatLocations(projects, worktreesByProject),
    [projects, worktreesByProject],
  );
  const items = useMemo(
    () =>
      orderByMru(
        MRU_SCOPE,
        openChatTabs(locations, (e) => getProjectTabs(e).tabs),
        (i) => i.id,
      ),
    // tabsVersion / mruVersion: re-read the module stores when either changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locations, tabsVersion, mruVersion],
  );

  const activeChat =
    currentEncoded && activeTabId
      ? getProjectTabs(currentEncoded).tabs.find((t) => t.id === activeTabId)
      : undefined;
  const currentIndex =
    activeChat?.kind === "chat" && currentEncoded
      ? items.findIndex(
          (i) => i.id === chatTerminalId(currentEncoded, activeChat.sessionId),
        )
      : -1;

  const switcher = useTabSwitcher({
    id: "chats",
    enabled,
    triggerCodes: ["Tab"],
    items,
    currentIndex,
    onCommit: onNavigate,
  });

  const [titles, setTitles] = useState<TitlesByEncoded>(new Map());
  const encodedsKey = useMemo(
    () => [...new Set(items.map((i) => i.encoded))].sort().join("\n"),
    [items],
  );
  useEffect(() => {
    if (!enabled || !encodedsKey) return;
    let cancelled = false;
    fetchTitles(encodedsKey.split("\n")).then(
      (next) => {
        if (!cancelled) setTitles(next);
      },
      (err: unknown) =>
        console.error("chat switcher: listSessions failed", err),
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, encodedsKey, switcher.active]);

  if (!switcher.active) return null;
  return (
    <SwitcherOverlay
      title="Chats"
      index={switcher.index}
      items={items.map((i) => ({
        key: i.id,
        label: titleOf(i, titles),
        sub: i.worktreeName
          ? `${i.projectName} · ${i.worktreeName}`
          : i.projectName,
        worktree: i.worktreeName !== null,
        status: { chatId: i.id },
      }))}
    />
  );
}
