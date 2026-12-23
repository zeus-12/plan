import { createHash } from "crypto";
import { realpath } from "fs/promises";
import { extname, join } from "path";
import { shell, type BrowserWindow, type WebFrameMain } from "electron";
import type { PreviewEvent, PreviewOpenResult } from "@/common/shared-types";
import { listFilesUnder } from "@/main/fs/file-listing";
import { resolveProjectFilePath } from "@/main/fs/project-files";
import { resolveProjectCwd } from "@/main/providers/claude-code/projects";
import {
  closeHtmlSite,
  HTML_SCHEME,
  openHtmlSite,
  restartHtmlSiteWatch,
} from "./html-preview";
import { MDX_PAGE_PATH } from "./mdx-protocol";
import { closeMdxPage, openMdxPage } from "./mdx-server";
import { getMdxStylesheet, setMdxStylesheet } from "./mdx-stylesheets";
import { packageRootOf } from "./paths";

/** Live HTML and MDX previews: opening, closing, and what their pages report. */

const STYLESHEET = /\.(css|scss|sass|less)$/i;
const STYLESHEET_SCAN_LIMIT = 20_000;

/** Preview id → how many viewers show it. */
const open = new Map<string, number>();
let previewWindow: BrowserWindow | null = null;

const emit = (event: PreviewEvent) => {
  if (!previewWindow || previewWindow.isDestroyed()) return;
  previewWindow.webContents.send("preview:event", event);
};

const previewId = (encoded: string, path: string) =>
  createHash("sha256").update(`${encoded}\0${path}`).digest("hex").slice(0, 32);

function idFromUrl(raw: string): string | null {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const id =
    url.protocol === `${HTML_SCHEME}:`
      ? url.host
      : url.hostname === "127.0.0.1" && url.pathname.startsWith(MDX_PAGE_PATH)
        ? url.pathname.slice(MDX_PAGE_PATH.length)
        : null;
  return id && open.has(id) ? id : null;
}

/** The app's window is the top frame, so a preview is always its child. */
const isPreviewFrame = (frame: WebFrameMain | null | undefined) =>
  !!frame?.parent && frame.parent === frame.top && !!idFromUrl(frame.url);

function reload(id: string): void {
  if (!previewWindow || previewWindow.isDestroyed()) return;
  previewWindow.webContents.mainFrame.frames
    .find((f) => idFromUrl(f.url) === id)
    ?.reload();
}

export async function openPreview(
  encoded: string,
  relPath: string,
): Promise<PreviewOpenResult> {
  const id = previewId(encoded, relPath);
  open.set(id, (open.get(id) ?? 0) + 1);
  const result = await resolvePreview(id, encoded, relPath);
  if (!result.ok) closePreview(id);
  return result;
}

async function resolvePreview(
  id: string,
  encoded: string,
  relPath: string,
): Promise<PreviewOpenResult> {
  try {
    const { cwd, file } = await locate(encoded, relPath);
    if (extname(file).toLowerCase() === ".mdx")
      return { ok: true, id, ...(await openMdx(id, cwd, file)) };
    const url = openHtmlSite(id, cwd, relPath, {
      change: () => reload(id),
      issue: (message) => emit({ kind: "issue", id, message }),
    });
    return { ok: true, id, url, mdx: null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function locate(encoded: string, relPath: string) {
  const [cwd, file] = await Promise.all([
    resolveProjectCwd(encoded),
    resolveProjectFilePath(encoded, relPath),
  ]);
  if (!file) throw new Error("This file is outside the project.");
  return { cwd, file };
}

function mdxPackage(cwd: string, file: string): string {
  const root = packageRootOf(file, cwd);
  if (!root)
    throw new Error(
      "No package.json in this file's folder or above it. MDX needs a project with React installed.",
    );
  return root;
}

async function openMdx(id: string, cwd: string, opened: string) {
  // Vite reports real paths; a symlinked root would match none of them.
  const [root, file] = await Promise.all([
    realpath(mdxPackage(cwd, opened)),
    realpath(opened),
  ]);
  const [stylesheet, listing] = await Promise.all([
    getMdxStylesheet(root),
    listFilesUnder(root, STYLESHEET_SCAN_LIMIT),
  ]);
  const url = await openMdxPage(
    id,
    { root, file, stylesheet: stylesheet && join(root, stylesheet) },
    (dead) =>
      emit({
        kind: "issue",
        id: dead,
        message: "The MDX preview server stopped. Reopen the preview.",
      }),
  );
  return {
    url,
    mdx: {
      stylesheet,
      stylesheets: listing.files.filter((f) => STYLESHEET.test(f)),
    },
  };
}

/** For a preview already open: the same page with another stylesheet. */
export async function setPreviewStylesheet(
  encoded: string,
  relPath: string,
  stylesheet: string | null,
): Promise<PreviewOpenResult> {
  try {
    const { cwd, file } = await locate(encoded, relPath);
    await setMdxStylesheet(mdxPackage(cwd, file), stylesheet);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return resolvePreview(previewId(encoded, relPath), encoded, relPath);
}

export function closePreview(id: string): void {
  const left = (open.get(id) ?? 0) - 1;
  if (left > 0) {
    open.set(id, left);
    return;
  }
  open.delete(id);
  closeHtmlSite(id);
  closeMdxPage(id);
}

export function closeAllPreviews(): void {
  for (const id of [...open.keys()]) {
    open.set(id, 1);
    closePreview(id);
  }
}

/** A preview link that wants a new window has none here: show it in place. */
export function openInPreview(url: string): boolean {
  const id = idFromUrl(url);
  if (!id) return false;
  emit({ kind: "navigate", id, url });
  return true;
}

export function bridgePreviews(win: BrowserWindow): void {
  previewWindow = win;
  const wc = win.webContents;

  wc.on("did-start-navigation", (e) => {
    if (e.isSameDocument) return;
    if (e.isMainFrame) {
      closeAllPreviews();
      return;
    }
    const id = idFromUrl(e.url);
    if (!id || e.frame?.parent !== wc.mainFrame) return;
    restartHtmlSiteWatch(id);
    emit({ kind: "start", id });
  });

  wc.on("will-frame-navigate", (e) => {
    if (!isPreviewFrame(e.frame) || idFromUrl(e.url)) return;
    e.preventDefault();
    if (/^https?:/.test(e.url)) void shell.openExternal(e.url);
  });

  wc.on("console-message", (e) => {
    if (e.level !== "error" || !e.frame || !isPreviewFrame(e.frame)) return;
    const id = idFromUrl(e.frame.url);
    if (id) emit({ kind: "issue", id, message: e.message });
  });

  wc.on("before-input-event", (_e, input) => {
    if (open.size === 0 || (input.type !== "keyDown" && input.type !== "keyUp"))
      return;
    const modifier = ["Control", "Meta", "Alt", "Shift"].includes(input.key);
    if (!modifier && !input.control && !input.meta) return;
    emit({
      kind: "key",
      type: input.type === "keyDown" ? "keydown" : "keyup",
      key: input.key,
      code: input.code,
      ctrlKey: input.control,
      metaKey: input.meta,
      altKey: input.alt,
      shiftKey: input.shift,
      repeat: input.isAutoRepeat,
    });
  });
}
