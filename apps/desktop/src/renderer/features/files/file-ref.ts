import { createContext, useContext } from "react";
import type { FileRefLocation } from "@/common/shared-types";
import { defaultExternalApp } from "@/renderer/features/external-apps/external-apps-store";
import { pushToast } from "@/renderer/lib/toast-store";

/** The workspace a file reference is read in, and how it opens a project file. */
export interface FileRefHost {
  encoded: string;
  openInViewer: (
    relPath: string,
    line: number | null,
    col: number | null,
  ) => void;
}

export const FileRefHostContext = createContext<FileRefHost | null>(null);

export const useFileRefHost = () => useContext(FileRefHostContext);

/** An absolute path, or a file:// URL — the only references resolvable without a base. */
export const isLocalFileRef = (ref: string) =>
  ref.startsWith("file://") || (ref.startsWith("/") && !ref.startsWith("//"));

/**
 * The strings to try for a reference as written: verbatim first, then
 * percent-decoded, since markdown links often encode spaces.
 */
export function fileRefCandidates(ref: string): string[] {
  let decoded = ref;
  try {
    decoded = decodeURI(ref);
  } catch {
    // Not valid percent-encoding; the verbatim reading is the only one.
  }
  return decoded === ref ? [ref] : [ref, decoded];
}

export const locateFileRef = (encoded: string, ref: string) =>
  window.electronAPI.locateFileRef(encoded, fileRefCandidates(ref));

export function fileUrl(absPath: string): string {
  return `file://${absPath.split("/").map(encodeURIComponent).join("/")}`;
}

/** Opens the file in Plan's own viewer; undefined when no workspace path reaches it. */
export function planOpener(
  host: FileRefHost,
  loc: FileRefLocation,
): (() => void) | undefined {
  if (loc.kind !== "project") return undefined;
  const { relPath, line, col } = loc;
  return () => host.openInViewer(relPath, line, col);
}

/**
 * A project file opens in the file viewer at its line; a file outside every
 * workspace path opens in the app remembered for its extension.
 */
export function openFileRef(host: FileRefHost, loc: FileRefLocation) {
  const inPlan = planOpener(host, loc);
  if (inPlan) {
    inPlan();
    return;
  }
  const failed = (title: string) => pushToast({ title }, 4_000);
  void defaultExternalApp(
    { scope: "file", path: loc.absPath },
    { path: loc.absPath },
  )
    .then((app) => {
      if (!app) return failed("No app to open this file in.");
      return window.electronAPI
        .openPathInExternalApp(app.id, loc.absPath, loc.line)
        .then((r) => {
          if (!r.ok) failed(r.error ?? "Could not open that app.");
        });
    })
    .catch(() => failed("Could not open that file."));
}
