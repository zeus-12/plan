import { createReadStream } from "fs";
import { realpath, stat } from "fs/promises";
import { extname, join, relative } from "path";
import { Readable } from "stream";
import { protocol } from "electron";
import { lookup } from "mrmime";
import { parseByteRange } from "./byte-range";
import { ServedFilesWatch } from "./served-files-watch";
import { isInside } from "./paths";

/**
 * Serves a project's files to an HTML preview at `plan-preview://<id>/<path>`.
 * Each preview is its own origin, so a page can reach neither Plan's window
 * nor another preview, and no port is opened on the machine.
 */

export const HTML_SCHEME = "plan-preview";

const NEEDS_BUILD = new Set([".tsx", ".mts", ".jsx", ".vue", ".svelte"]);

interface Site {
  root: string;
  watch: ServedFilesWatch;
  onIssue: (message: string) => void;
}

const sites = new Map<string, Site>();

export function registerHtmlScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: HTML_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        codeCache: true,
      },
    },
  ]);
}

export function handleHtmlScheme(): void {
  protocol.handle(HTML_SCHEME, async (request) => {
    const url = new URL(request.url);
    const site = sites.get(url.host);
    if (!site) return new Response("Preview closed", { status: 404 });
    try {
      return await serve(site, request, url);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      site.onIssue(`${url.pathname}: ${message}`);
      return new Response(message, { status: 500 });
    }
  });
}

export function openHtmlSite(
  id: string,
  root: string,
  relPath: string,
  on: { change: () => void; issue: (message: string) => void },
): string {
  closeHtmlSite(id);
  sites.set(id, {
    root,
    watch: new ServedFilesWatch(on.change),
    onIssue: on.issue,
  });
  const path = relPath.split("/").map(encodeURIComponent).join("/");
  return `${HTML_SCHEME}://${id}/${path}`;
}

export function closeHtmlSite(id: string): void {
  sites.get(id)?.watch.clear();
  sites.delete(id);
}

/** The next load declares its own files, so stop following the last one's. */
export function restartHtmlSiteWatch(id: string): void {
  sites.get(id)?.watch.clear();
}

async function serve(
  site: Site,
  request: Request,
  url: URL,
): Promise<Response> {
  const pathname = decodeURIComponent(url.pathname);
  let file = join(site.root, pathname);
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    if (!pathname.endsWith("/"))
      return Response.redirect(`${url.origin}${url.pathname}/${url.search}`);
    file = join(file, "index.html");
    info = await stat(file).catch(() => null);
  }
  site.watch.add(file);

  const shown = relative(site.root, file);
  if (!info?.isFile()) {
    site.onIssue(`Not found: ${shown}`);
    return new Response(`Not found: ${shown}`, { status: 404 });
  }
  const [realRoot, realFile] = await Promise.all([
    realpath(site.root),
    realpath(file),
  ]);
  if (!isInside(realRoot, realFile)) {
    site.onIssue(`Outside the project: ${shown}`);
    return new Response("Outside the project", { status: 403 });
  }
  if (NEEDS_BUILD.has(extname(file).toLowerCase()))
    site.onIssue(
      `${shown} needs a build step. Browsers can't run it directly, so open the built page or the dev server instead.`,
    );

  const headers: Record<string, string> = {
    "Content-Type": contentType(file),
    "Cache-Control": "no-store",
    "Accept-Ranges": "bytes",
  };
  const range = parseByteRange(request.headers.get("range"), info.size);
  if (range === "unsatisfiable")
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${info.size}` },
    });
  if (range) {
    headers["Content-Range"] = `bytes ${range.start}-${range.end}/${info.size}`;
    headers["Content-Length"] = String(range.end - range.start + 1);
  } else {
    headers["Content-Length"] = String(info.size);
  }
  const body = Readable.toWeb(
    createReadStream(file, range ?? undefined),
  ) as ReadableStream;
  return new Response(body, { status: range ? 206 : 200, headers });
}

function contentType(file: string): string {
  // The registered type is MPEG video, a baffling thing to read in an error.
  if (extname(file) === ".ts") return "text/typescript";
  const type = lookup(file) ?? "application/octet-stream";
  return type === "text/html" ? "text/html; charset=utf-8" : type;
}
