import { useSyncExternalStore } from "react";
import { createPersistedValue } from "@/renderer/lib/external-value";
import type { ExternalApp } from "@/common/shared-types";
import {
  fileExtension,
  mediaKind,
} from "@/renderer/features/files/image-paths";

/**
 * The "Open in…" app list and which app each button opens by default.
 *
 * The list is NOT a local guess — it comes from main, the only side that can
 * ask the OS what's installed. Until that answer lands the list is empty and
 * the UI renders nothing, rather than offering an app we haven't confirmed.
 *
 * Defaults are remembered separately for the window header's button and, for
 * file buttons, per file extension: picking Preview for a .png must not make
 * Preview the way .ts files open.
 */

/** Which remembered default a button reads and writes. */
export type OpenTarget =
  | { scope: "header"; isFolder: boolean }
  | { scope: "file"; path: string };

const headerPick = createPersistedValue<string | null>(
  "plan.openInApp",
  (raw) => (typeof raw === "string" ? raw : null),
);

const extensionPicks = createPersistedValue<Record<string, string>>(
  "plan.openInApp.byExtension",
  (raw) =>
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? Object.fromEntries(
          Object.entries(raw).filter(
            (e): e is [string, string] => typeof e[1] === "string",
          ),
        )
      : {},
);

const NO_EXTENSION = "";

let apps: ExternalApp[] = [];
let fetched: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load(): Promise<void> {
  fetched ??= window.electronAPI
    .listExternalApps()
    .then((list) => {
      apps = list;
      listeners.forEach((l) => l());
    })
    .catch(() => {
      // Leave it empty — an app we can't confirm must not be offered.
    });
  return fetched;
}

function subscribe(listener: () => void): () => void {
  void load();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Installed apps. Empty until main has answered, and off macOS. */
export function useExternalApps(): ExternalApp[] {
  return useSyncExternalStore(
    subscribe,
    () => apps,
    () => apps,
  );
}

const opensFolders = (app: ExternalApp) => app.kind !== "viewer";

/** The apps that can take this target: a viewer has nothing to show for a folder. */
export function appsFor(list: ExternalApp[], target: OpenTarget) {
  return target.scope === "header" && target.isFolder
    ? list.filter(opensFolders)
    : list;
}

const BUILT_IN_FOR_MEDIA = {
  image: "preview",
  video: "quicktime",
  audio: "quicktime",
} as const;

function firstEditor(list: ExternalApp[]) {
  return list.find((a) => a.kind === "editor") ?? list[0] ?? null;
}

/**
 * The app the primary button opens: the remembered pick when it is still
 * installed and can take the target, otherwise a built-in default — Preview for
 * images, QuickTime for video and audio, the first editor for everything else.
 * Null until main has answered, so callers can't act on an unconfirmed app.
 */
export function resolveDefault(
  list: ExternalApp[],
  target: OpenTarget,
  header: string | null,
  byExtension: Record<string, string>,
): ExternalApp | null {
  const usable = appsFor(list, target);
  const stored =
    target.scope === "header"
      ? header
      : byExtension[fileExtension(target.path) ?? NO_EXTENSION];
  const picked = usable.find((a) => a.id === stored);
  if (picked) return picked;
  const media = target.scope === "file" ? mediaKind(target.path) : null;
  const builtIn =
    media && usable.find((a) => a.id === BUILT_IN_FOR_MEDIA[media]);
  return builtIn ?? firstEditor(usable);
}

export function getDefaultExternalApp(target: OpenTarget): ExternalApp | null {
  return resolveDefault(apps, target, headerPick.get(), extensionPicks.get());
}

function remember(target: OpenTarget, appId: string) {
  if (target.scope === "header") {
    headerPick.set(appId);
    return;
  }
  const ext = fileExtension(target.path) ?? NO_EXTENSION;
  extensionPicks.set({ ...extensionPicks.get(), [ext]: appId });
}

/** The target's default app plus a setter that makes a pick sticky for it. */
export function useDefaultExternalApp(
  target: OpenTarget,
): [ExternalApp | null, (id: string) => void] {
  const list = useExternalApps();
  const header = headerPick.useValue();
  const byExtension = extensionPicks.useValue();
  return [
    resolveDefault(list, target, header, byExtension),
    (id) => remember(target, id),
  ];
}

export function preloadExternalApps(): void {
  void load();
}
