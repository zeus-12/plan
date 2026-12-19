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
import { tabDetail, tabTitle } from "./tab-labels";
import { useCtrlTabEverywhereEnabled } from "./open-tab-switcher-setting";

const MRU_SCOPE = "open-tabs";
const getMruVersion = () => getMruScopeVersion(MRU_SCOPE);

export interface TabLocation {
  encoded: string;
  projectEncoded: string;
  worktreeId: string | null;
  projectName: string;
  worktreeName: string | null;
}

export interface TabTarget {
  encoded: string;
  projectEncoded: string;
  worktreeId: string | null;
  tab: Tab;
}

export interface TabSwitchItem extends TabTarget {
  id: string;
  projectName: string;
  worktreeName: string | null;
}

export function switchItemId(encoded: string, tabId: string): string {
  return JSON.stringify([encoded, tabId]);
}

export function tabLocations(
  projects: ProjectEntry[],
  worktreesByProject: Map<string, WorktreeRecord[]>,
): TabLocation[] {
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

/** Every open tab in `locations`, in location then tab order. */
export function openTabs(
  locations: TabLocation[],
  tabsOf: (encoded: string) => Tab[],
): TabSwitchItem[] {
  return locations.flatMap((loc) =>
    tabsOf(loc.encoded).map((tab) => ({
      id: switchItemId(loc.encoded, tab.id),
      encoded: loc.encoded,
      projectEncoded: loc.projectEncoded,
      worktreeId: loc.worktreeId,
      projectName: loc.projectName,
      worktreeName: loc.worktreeName,
      tab,
    })),
  );
}

type TitlesByEncoded = Map<string, Map<string, string | null>>;

async function fetchChatTitles(encodeds: string[]): Promise<TitlesByEncoded> {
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

function titleOf(item: TabSwitchItem, chatTitles: TitlesByEncoded): string {
  return tabTitle(
    item.tab,
    item.encoded,
    (sessionId) =>
      chatTitles.get(item.encoded)?.get(sessionId) ??
      (isNewSession(sessionId) ? "New chat" : "Chat"),
  );
}

function subOf(item: TabSwitchItem): string {
  const place = item.worktreeName
    ? `${item.projectName} · ${item.worktreeName}`
    : item.projectName;
  return item.tab.kind === "chat" || item.tab.kind === "scratch"
    ? place
    : `${place} · ${tabDetail(item.tab)}`;
}

interface Props {
  projects: ProjectEntry[];
  worktreesByProject: Map<string, WorktreeRecord[]>;
  /** The worktree (or working copy) on screen. */
  currentEncoded: string | null;
  onNavigate: (t: TabTarget) => void;
}

/** Ctrl+Tab across every open tab in every project and worktree, when enabled in Settings. */
export function OpenTabSwitcher({
  projects,
  worktreesByProject,
  currentEncoded,
  onNavigate,
}: Props) {
  const enabled = useCtrlTabEverywhereEnabled();
  const tabsVersion = useTabsVersion();
  const mruVersion = useSyncExternalStore(
    subscribeMru,
    getMruVersion,
    getMruVersion,
  );
  const activeTabId = useActiveTabId(currentEncoded);
  const currentId =
    currentEncoded && activeTabId
      ? switchItemId(currentEncoded, activeTabId)
      : null;

  useEffect(() => {
    if (currentId) recordUse(MRU_SCOPE, currentId);
  }, [currentId]);

  const locations = useMemo(
    () => tabLocations(projects, worktreesByProject),
    [projects, worktreesByProject],
  );
  const items = useMemo(
    () =>
      orderByMru(
        MRU_SCOPE,
        openTabs(locations, (e) => getProjectTabs(e).tabs),
        (i) => i.id,
      ),
    // tabsVersion / mruVersion: re-read the module stores when either changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locations, tabsVersion, mruVersion],
  );

  const switcher = useTabSwitcher({
    id: "open-tabs",
    enabled,
    triggerCodes: ["Tab"],
    items,
    currentIndex: currentId ? items.findIndex((i) => i.id === currentId) : -1,
    onCommit: onNavigate,
  });

  const [chatTitles, setChatTitles] = useState<TitlesByEncoded>(new Map());
  const chatEncodedsKey = useMemo(
    () =>
      [
        ...new Set(
          items.filter((i) => i.tab.kind === "chat").map((i) => i.encoded),
        ),
      ]
        .sort()
        .join("\n"),
    [items],
  );
  useEffect(() => {
    if (!enabled || !chatEncodedsKey) return;
    let cancelled = false;
    fetchChatTitles(chatEncodedsKey.split("\n")).then(
      (next) => {
        if (!cancelled) setChatTitles(next);
      },
      (err: unknown) =>
        console.error("open tab switcher: listSessions failed", err),
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, chatEncodedsKey, switcher.active]);

  if (!switcher.active) return null;
  return (
    <SwitcherOverlay
      title="Open tabs"
      index={switcher.index}
      items={items.map((i) => ({
        key: i.id,
        label: titleOf(i, chatTitles),
        sub: subOf(i),
        worktree: i.worktreeName !== null,
        status:
          i.tab.kind === "chat"
            ? { chatId: chatTerminalId(i.encoded, i.tab.sessionId) }
            : undefined,
      }))}
    />
  );
}
