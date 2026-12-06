import { useEffect, useReducer, useSyncExternalStore } from "react";
import planIcon from "@/renderer/assets/plan-icon.png?url";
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

export type OpenAddress =
  | { path: string }
  | { encoded: string; relPath: string | null; subPath: string };

export const PLAN_APP: ExternalApp = {
  id: "plan",
  label: "Plan",
  kind: "editor",
  icon: planIcon,
};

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

const viewerAnswers = new Map<string, readonly string[]>();

export function viewerIdsFor(address: OpenAddress): Promise<string[]> {
  if ("path" in address) {
    return window.electronAPI.viewersForPath(address.path);
  }
  if (address.relPath === null) return Promise.resolve([]);
  return window.electronAPI.viewersForTarget(
    address.encoded,
    address.relPath,
    address.subPath,
  );
}

/** undefined until main has answered; the last answer for the same address shows at once. */
export function useViewerIds(
  address: OpenAddress,
): readonly string[] | undefined {
  const key = JSON.stringify(address);
  const [, answered] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let live = true;
    viewerIdsFor(JSON.parse(key) as OpenAddress).then(
      (ids) => {
        if (viewerAnswers.get(key)?.join() === ids.join()) return;
        viewerAnswers.set(key, ids);
        if (live) answered();
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [key]);
  return viewerAnswers.get(key);
}

export function appsFor(
  installed: readonly ExternalApp[],
  viewerIds: readonly string[],
  inPlan: boolean,
): ExternalApp[] {
  const external = installed.filter(
    (a) => a.kind !== "viewer" || viewerIds.includes(a.id),
  );
  return inPlan ? [PLAN_APP, ...external] : external;
}

const BUILT_IN_FOR_MEDIA = {
  image: "preview",
  video: "quicktime",
  audio: "quicktime",
} as const;

function firstEditor(list: readonly ExternalApp[]) {
  return list.find((a) => a.kind === "editor") ?? list[0] ?? null;
}

export function resolveDefault(
  usable: readonly ExternalApp[],
  target: OpenTarget,
  header: string | null,
  byExtension: Record<string, string>,
): ExternalApp | null {
  const stored =
    target.scope === "header"
      ? header
      : byExtension[fileExtension(target.path) ?? NO_EXTENSION];
  const picked = usable.find((a) => a.id === stored);
  if (picked) return picked;
  const plan = usable.find((a) => a.id === PLAN_APP.id);
  if (plan) return plan;
  const media = target.scope === "file" ? mediaKind(target.path) : null;
  const builtIn = media
    ? usable.find((a) => a.id === BUILT_IN_FOR_MEDIA[media])
    : undefined;
  return builtIn ?? firstEditor(usable);
}

export async function defaultExternalApp(
  target: OpenTarget,
  address: OpenAddress,
): Promise<ExternalApp | null> {
  const [, viewerIds] = await Promise.all([load(), viewerIdsFor(address)]);
  return resolveDefault(
    appsFor(apps, viewerIds, false),
    target,
    headerPick.get(),
    extensionPicks.get(),
  );
}

function remember(target: OpenTarget, appId: string) {
  if (target.scope === "header") {
    headerPick.set(appId);
    return;
  }
  const ext = fileExtension(target.path) ?? NO_EXTENSION;
  extensionPicks.set({ ...extensionPicks.get(), [ext]: appId });
}

export function useDefaultExternalApp(
  target: OpenTarget,
  usable: readonly ExternalApp[],
): [ExternalApp | null, (id: string) => void] {
  const header = headerPick.useValue();
  const byExtension = extensionPicks.useValue();
  return [
    resolveDefault(usable, target, header, byExtension),
    (id) => remember(target, id),
  ];
}

export function preloadExternalApps(): void {
  void load();
}
