import { createReadStream } from "fs";
import { readFile, stat } from "fs/promises";
import { StringDecoder } from "string_decoder";
import { join, relative } from "path";
import { resolveProjectCwd } from "@/main/providers/claude-code/projects";
import { listFilesUnder } from "./file-listing";
import { extOf, looksBinary } from "./fs-util";
import {
  PROJECT_FILE_LIMIT,
  type ProjectFile,
  type ProjectFileIndex,
  type SearchOptions,
  type SearchResult,
  type SearchFileResult,
  type SearchMatch,
} from "@/common/shared-types";

const MAX_READ_BYTES = 2 * 1024 * 1024;

const fileListCache = new Map<string, Promise<ProjectFileIndex>>();

export function invalidateFileList(encoded: string): void {
  fileListCache.delete(encoded);
}

export function listProjectFiles(encoded: string): Promise<ProjectFileIndex> {
  let p = fileListCache.get(encoded);
  if (!p) {
    p = resolveProjectCwd(encoded).then((cwd) =>
      listFilesUnder(cwd, PROJECT_FILE_LIMIT),
    );
    fileListCache.set(encoded, p);
    p.catch(() => {
      if (fileListCache.get(encoded) === p) fileListCache.delete(encoded);
    });
  }
  return p;
}

export async function readProjectFile(
  encoded: string,
  relPath: string,
): Promise<ProjectFile | null> {
  const cwd = await resolveProjectCwd(encoded);
  const full = join(cwd, relPath);
  const rel = relative(cwd, full);
  if (rel.startsWith("..") || rel === "") return null;
  try {
    const buf = await readFile(full);
    const binary = looksBinary(buf);
    const truncated = buf.length > MAX_READ_BYTES;
    return {
      text: binary ? "" : buf.subarray(0, MAX_READ_BYTES).toString("utf-8"),
      truncated,
      binary,
    };
  } catch {
    return null;
  }
}

export async function resolveProjectFilePath(
  encoded: string,
  relPath: string,
): Promise<string | null> {
  const cwd = await resolveProjectCwd(encoded);
  const full = join(cwd, relPath);
  const rel = relative(cwd, full);
  if (rel.startsWith("..") || rel === "") return null;
  return full;
}

const SEARCH_MAX_MATCHES = 5000;
const SEARCH_MAX_PER_LINE = 500;
const SEARCH_MAX_LINE_LEN = 2000;
const SEARCH_CONCURRENCY = 16;

const BINARY_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "tif",
  "tiff",
  "pdf",
  "zip",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "tar",
  "mp4",
  "mov",
  "avi",
  "mkv",
  "webm",
  "mp3",
  "wav",
  "flac",
  "ogg",
  "m4a",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "wasm",
  "node",
  "dylib",
  "so",
  "dll",
  "exe",
  "bin",
  "dat",
  "class",
  "jar",
  "o",
  "a",
  "lib",
  "pyc",
  "pdb",
  "heic",
  "psd",
  "sketch",
  "ai",
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSearchRegex(query: string, opts: SearchOptions): RegExp {
  let source = opts.regex ? query : escapeRegExp(query);
  if (opts.wholeWord) source = `\\b(?:${source})\\b`;
  return new RegExp(source, opts.caseSensitive ? "g" : "gi");
}

function lineRanges(
  line: string,
  re: RegExp,
): { start: number; end: number }[] {
  re.lastIndex = 0;
  const out: { start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (m[0].length === 0) {
      re.lastIndex = end + 1;
      if (re.lastIndex > line.length) break;
      continue;
    }
    out.push({ start, end });
    if (out.length >= SEARCH_MAX_PER_LINE) break;
  }
  return out;
}

// Keeps any "\r" before "\n" so match columns line up with the file viewer.
async function* streamLines(full: string): AsyncGenerator<string> {
  const stream = createReadStream(full, { highWaterMark: 1 << 16 });
  const decoder = new StringDecoder("utf-8");
  let rem = "";
  let first = true;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      if (first) {
        first = false;
        if (looksBinary(chunk)) return;
      }
      rem += decoder.write(chunk);
      let nl = rem.indexOf("\n");
      while (nl !== -1) {
        yield rem.slice(0, nl);
        rem = rem.slice(nl + 1);
        nl = rem.indexOf("\n");
      }
    }
  } finally {
    stream.destroy();
  }
  rem += decoder.end();
  if (rem.length > 0) yield rem;
}

export async function searchProjectFiles(
  encoded: string,
  query: string,
  opts: SearchOptions,
): Promise<SearchResult> {
  if (!query) return { files: [], totalMatches: 0, truncated: false };

  let re: RegExp;
  try {
    re = buildSearchRegex(query, opts);
  } catch (err) {
    return {
      files: [],
      totalMatches: 0,
      truncated: false,
      error: err instanceof Error ? err.message : "Invalid pattern",
    };
  }

  try {
    const cwd = await resolveProjectCwd(encoded);
    const { files: paths } = await listProjectFiles(encoded);

    const results: SearchFileResult[] = [];
    let totalMatches = 0;
    let truncated = false;

    let cursor = 0;
    async function worker() {
      while (cursor < paths.length && !truncated) {
        const rel = paths[cursor++];
        if (BINARY_EXTS.has(extOf(rel))) continue;
        const full = join(cwd, rel);
        try {
          const st = await stat(full);
          if (!st.isFile()) continue;
        } catch {
          continue;
        }

        const matches: SearchMatch[] = [];
        let lineNo = 0;
        try {
          for await (const line of streamLines(full)) {
            lineNo++;
            const ranges = lineRanges(line, re);
            if (ranges.length === 0) continue;
            const text =
              line.length > SEARCH_MAX_LINE_LEN
                ? line.slice(0, SEARCH_MAX_LINE_LEN)
                : line;
            matches.push({ line: lineNo, text, ranges });
            totalMatches += ranges.length;
            if (totalMatches >= SEARCH_MAX_MATCHES) {
              truncated = true;
              break;
            }
          }
        } catch {
          // Unreadable mid-stream: keep what matched before the error.
        }
        if (matches.length > 0) results.push({ path: rel, matches });
      }
    }

    await Promise.all(
      Array.from(
        { length: Math.min(SEARCH_CONCURRENCY, paths.length) },
        worker,
      ),
    );

    results.sort((a, b) => a.path.localeCompare(b.path));
    return { files: results, totalMatches, truncated };
  } catch (err) {
    return {
      files: [],
      totalMatches: 0,
      truncated: false,
      error: err instanceof Error ? err.message : "Search failed",
    };
  }
}
