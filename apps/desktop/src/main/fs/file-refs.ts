import { realpath, stat } from "fs/promises";
import { isAbsolute, relative, sep } from "path";
import { fileURLToPath } from "url";
import { resolveProjectCwd } from "@/main/providers/claude-code/projects";
import type { FileRefLocation } from "@/common/shared-types";

const POSITION_SUFFIX = /^(.*?):(\d+)(?::(\d+))?$/;

function toPath(candidate: string): string | null {
  if (candidate.startsWith("file://")) {
    try {
      return fileURLToPath(candidate);
    } catch {
      return null;
    }
  }
  return isAbsolute(candidate) ? candidate : null;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** `path` relative to `root` when it lies inside it, else null. */
function inside(root: string, path: string): string | null {
  const rel = relative(root, path);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

/**
 * Each reading of a candidate, most literal first: a file may really be named
 * `notes:12`, so the suffix is only taken as a position when the whole string
 * isn't a file.
 */
function readings(candidate: string) {
  const out: { path: string; line: number | null; col: number | null }[] = [];
  const whole = toPath(candidate);
  if (whole) out.push({ path: whole, line: null, col: null });
  const m = POSITION_SUFFIX.exec(candidate);
  const path = m && toPath(m[1]);
  if (m && path) {
    out.push({
      path,
      line: Number(m[2]),
      col: m[3] ? Number(m[3]) : null,
    });
  }
  return out;
}

async function relativeToWorkspace(
  encoded: string,
  path: string,
): Promise<string | null> {
  const root = await resolveProjectCwd(encoded);
  const lexical = inside(root, path);
  if (lexical) return lexical;
  // /tmp vs /private/tmp and symlinked checkouts name the same file two ways.
  const [realRoot, realPath] = await Promise.all([
    realpath(root).catch(() => null),
    realpath(path).catch(() => null),
  ]);
  return realRoot && realPath ? inside(realRoot, realPath) : null;
}

export async function locateFileRef(
  encoded: string,
  candidates: string[],
): Promise<FileRefLocation | null> {
  for (const candidate of candidates) {
    for (const r of readings(candidate)) {
      if (!(await isFile(r.path))) continue;
      const relPath = await relativeToWorkspace(encoded, r.path);
      const position = { absPath: r.path, line: r.line, col: r.col };
      return relPath
        ? { kind: "project", relPath, ...position }
        : { kind: "outside", ...position };
    }
  }
  return null;
}
