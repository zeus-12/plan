import { useCallback, useSyncExternalStore } from "react";
import { mostRecentUsed } from "./mru-store";
import {
  chatScrollKey,
  forgetChatScroll,
} from "@/renderer/features/chat/transcript/chat-scroll-store";

/**
 * Content-pane tabs, keyed by project `encoded`. Lives at module scope so it
 * survives `ProjectWorkspace` remounts (the workspace is keyed by `encoded`).
 * That keying is exactly what scopes tabs to a worktree: switching to a
 * different worktree reads that worktree's tabs (empty for a fresh one),
 * switching back restores the old ones. Persisted to localStorage so the set
 * also survives a full app quit & relaunch.
 *
 * A tab is identified by `id`, derived from WHAT it points at (file path / diff
 * target / session) so opening the same thing twice focuses the existing tab
 * instead of duplicating it. Titles and icons are NOT stored — they're derived
 * at render time from live data (session title, file basename) so a renamed
 * chat or moved file stays current.
 */
export type Tab =
  | { id: string; kind: "file"; path: string }
  | {
      id: string;
      kind: "diff";
      subPath: string;
      path: string;
      staged: boolean;
      paneKey: string;
    }
  | { id: string; kind: "chat"; sessionId: string }
  | { id: string; kind: "pr"; subPath: string; number: number }
  | { id: string; kind: "scratch" }
  | {
      id: string;
      kind: "semantic";
      subPath: string;
      path: string;
      staged: boolean;
    };

/**
 * The scratchpad is a per-worktree singleton — one durable notepad per encoded.
 * Its tab id is constant so opening it twice focuses the existing tab, and the
 * content itself lives on disk (see main/scratch-store), not in the tab record.
 */
export const SCRATCH_TAB_ID = "scratch";

export type TabKind = Tab["kind"];

export function fileTabId(path: string): string {
  return `file:${path}`;
}
export function diffTabId(
  subPath: string,
  path: string,
  staged: boolean,
): string {
  return `diff:${subPath}::${path}::${staged ? "s" : "u"}`;
}
export function chatTabId(sessionId: string): string {
  return `chat:${sessionId}`;
}
export function semanticTabId(
  subPath: string,
  path: string,
  staged: boolean,
): string {
  return `semantic:${subPath}::${path}::${staged ? "s" : "u"}`;
}
export function prTabId(subPath: string, number: number): string {
  return `pr:${subPath}#${number}`;
}

let paneSeq = 0;
// A diff tab's React key: unlike its id, it survives following the file across
// staged/unstaged, so the pane keeps its scroll instead of remounting.
function nextPaneKey(): string {
  return `pane:${++paneSeq}`;
}

export function makeFileTab(path: string): Tab {
  return { id: fileTabId(path), kind: "file", path };
}
export function makeDiffTab(
  subPath: string,
  path: string,
  staged: boolean,
  paneKey = nextPaneKey(),
): Tab {
  return {
    id: diffTabId(subPath, path, staged),
    kind: "diff",
    subPath,
    path,
    staged,
    paneKey,
  };
}
export function makeChatTab(sessionId: string): Tab {
  return { id: chatTabId(sessionId), kind: "chat", sessionId };
}
export function makePrTab(subPath: string, number: number): Tab {
  return { id: prTabId(subPath, number), kind: "pr", subPath, number };
}
export function makeSemanticTab(
  subPath: string,
  path: string,
  staged: boolean,
): Tab {
  return {
    id: semanticTabId(subPath, path, staged),
    kind: "semantic",
    subPath,
    path,
    staged,
  };
}
export function makeScratchTab(): Tab {
  return { id: SCRATCH_TAB_ID, kind: "scratch" };
}

interface TabsState {
  tabs: Tab[];
  activeId: string | null;
}

const EMPTY: TabsState = { tabs: [], activeId: null };

/**
 * MRU scope shared with the Ctrl+Tab switcher: the same per-worktree usage
 * order powers both, so Cmd+W lands on the tab you'd Ctrl+Tab back to.
 */
function mruScope(encoded: string): string {
  return `tabs:${encoded}`;
}

const store = new Map<string, TabsState>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function storageKey(encoded: string): string {
  return `plan.tabs.${encoded}`;
}

/** Narrow an unknown parsed value into a Tab, dropping anything malformed. */
function reviveTab(raw: unknown): Tab | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (t.kind === "file" && typeof t.path === "string") {
    return makeFileTab(t.path);
  }
  if (
    t.kind === "diff" &&
    typeof t.subPath === "string" &&
    typeof t.path === "string" &&
    typeof t.staged === "boolean"
  ) {
    return makeDiffTab(t.subPath, t.path, t.staged);
  }
  if (t.kind === "chat" && typeof t.sessionId === "string") {
    return makeChatTab(t.sessionId);
  }
  if (
    t.kind === "pr" &&
    typeof t.subPath === "string" &&
    typeof t.number === "number"
  ) {
    return makePrTab(t.subPath, t.number);
  }
  if (t.kind === "scratch") {
    return makeScratchTab();
  }
  if (
    t.kind === "semantic" &&
    typeof t.subPath === "string" &&
    typeof t.path === "string" &&
    typeof t.staged === "boolean"
  ) {
    return makeSemanticTab(t.subPath, t.path, t.staged);
  }
  return null;
}

function load(encoded: string): TabsState {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = window.localStorage.getItem(storageKey(encoded));
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as { tabs?: unknown; activeId?: unknown };
    const tabs = Array.isArray(parsed.tabs)
      ? parsed.tabs.map(reviveTab).filter((t): t is Tab => t !== null)
      : [];
    const activeId =
      typeof parsed.activeId === "string" &&
      tabs.some((t) => t.id === parsed.activeId)
        ? parsed.activeId
        : (tabs[tabs.length - 1]?.id ?? null);
    return { tabs, activeId };
  } catch {
    return EMPTY;
  }
}

function get(encoded: string): TabsState {
  let state = store.get(encoded);
  if (!state) {
    state = load(encoded);
    store.set(encoded, state);
  }
  return state;
}

function persist(encoded: string, state: TabsState) {
  try {
    window.localStorage.setItem(storageKey(encoded), JSON.stringify(state));
  } catch {
    // localStorage can throw (private mode / quota) — keep the in-memory value.
  }
}

function set(encoded: string, next: TabsState) {
  store.set(encoded, next);
  persist(encoded, next);
  emit();
}

// ── Imperative API (works whether or not the workspace is mounted) ──────────
// Used for cross-worktree opens (the sessions dashboard opens a chat in a
// worktree that isn't mounted yet — the persisted state is read on mount) and
// for reconciling diff tabs against fresh git status outside React.

/** Current tabs for a worktree, loading from storage on first touch. */
export function getProjectTabs(encoded: string): TabsState {
  return get(encoded);
}

/** Focus an existing tab for this target, or append it and focus it. */
export function openProjectTab(encoded: string, tab: Tab) {
  const cur = get(encoded);
  const existing = cur.tabs.find((t) => t.id === tab.id);
  if (existing) {
    if (cur.activeId === tab.id) return;
    set(encoded, { ...cur, activeId: tab.id });
    return;
  }
  set(encoded, { tabs: [...cur.tabs, tab], activeId: tab.id });
}

/**
 * Remove a tab. If it was active, focus the tab you'd Ctrl+Tab back to — the
 * most-recently-used surviving tab — falling back to the tab immediately before
 * it (then after it) when there's no usage history yet, e.g. right after a boot.
 */
export function closeProjectTab(encoded: string, id: string) {
  const cur = get(encoded);
  const idx = cur.tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const closing = cur.tabs[idx];
  if (closing.kind === "chat") {
    forgetChatScroll(chatScrollKey(encoded, closing.sessionId));
  }
  const tabs = cur.tabs.filter((t) => t.id !== id);
  let activeId = cur.activeId;
  if (activeId === id) {
    const survivors = new Set(tabs.map((t) => t.id));
    const mruNext = mostRecentUsed(mruScope(encoded), survivors);
    const before = cur.tabs[idx - 1]?.id ?? cur.tabs[idx + 1]?.id ?? null;
    activeId = mruNext ?? before;
  }
  set(encoded, { tabs, activeId });
}

/**
 * Swap a tab in place, keeping its position and active-state — used when a diff
 * tab's identity changes (staging flips it from the unstaged to the staged side
 * and vice-versa), so the open tab follows the file across sides.
 */
export function replaceProjectTab(encoded: string, oldId: string, next: Tab) {
  const cur = get(encoded);
  const idx = cur.tabs.findIndex((t) => t.id === oldId);
  if (idx === -1) return;
  const wasActive = cur.activeId === oldId;
  // If a tab for the new identity is already open, just drop the old one and
  // (if it was active) move focus onto the survivor instead of duplicating.
  if (next.id !== oldId && cur.tabs.some((t) => t.id === next.id)) {
    const tabs = cur.tabs.filter((t) => t.id !== oldId);
    set(encoded, { tabs, activeId: wasActive ? next.id : cur.activeId });
    return;
  }
  const tabs = cur.tabs.map((t) => (t.id === oldId ? next : t));
  set(encoded, { tabs, activeId: wasActive ? next.id : cur.activeId });
}

export function setActiveProjectTab(encoded: string, id: string) {
  const cur = get(encoded);
  if (cur.activeId === id) return;
  if (!cur.tabs.some((t) => t.id === id)) return;
  set(encoded, { ...cur, activeId: id });
}

const getVersion = () => version;

/** Bumps on any tab change in any worktree. */
export function useTabsVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}

export function useActiveTabId(encoded: string | null): string | null {
  return useSyncExternalStore(
    subscribe,
    () => (encoded ? get(encoded).activeId : null),
    () => (encoded ? get(encoded).activeId : null),
  );
}

export interface ProjectTabs extends TabsState {
  /** Focus an existing tab for this target, or append it and focus it. */
  openTab: (tab: Tab) => void;
  /** Remove a tab; if it was active, fall back to its neighbour. */
  closeTab: (id: string) => void;
  /** Close whatever tab is currently active. */
  closeActive: () => void;
  setActive: (id: string) => void;
}

export function useProjectTabs(encoded: string): ProjectTabs {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => get(encoded),
    () => get(encoded),
  );

  const openTab = useCallback(
    (tab: Tab) => openProjectTab(encoded, tab),
    [encoded],
  );

  const closeTab = useCallback(
    (id: string) => closeProjectTab(encoded, id),
    [encoded],
  );

  const closeActive = useCallback(() => {
    const cur = get(encoded);
    if (cur.activeId) closeProjectTab(encoded, cur.activeId);
  }, [encoded]);

  const setActive = useCallback(
    (id: string) => setActiveProjectTab(encoded, id),
    [encoded],
  );

  return {
    tabs: snapshot.tabs,
    activeId: snapshot.activeId,
    openTab,
    closeTab,
    closeActive,
    setActive,
  };
}
