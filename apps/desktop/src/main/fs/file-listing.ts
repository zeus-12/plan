import { readdir } from "fs/promises";
import { join } from "path";
import { git } from "@/main/git/git-exec";
import type { ProjectFileIndex } from "@/common/shared-types";
import { IGNORED_DIRS, IGNORED_FILES } from "./ignored-dirs";

const GITLINK_MODE = "160000";

interface Listing {
  out: string[];
  limit: number;
}

const full = (l: Listing) => l.out.length > l.limit;

function splitZ(stdout: string): string[] {
  return stdout.split("\0").filter(Boolean);
}

function push(l: Listing, rel: string): void {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  if (!IGNORED_FILES.has(name)) l.out.push(rel);
}

async function isWorkTree(dir: string): Promise<boolean> {
  const r = await git(dir, ["rev-parse", "--is-inside-work-tree"]);
  return r.code === 0 && r.stdout.trim() === "true";
}

/**
 * What git shows for one repo: tracked files still on disk plus untracked ones
 * its ignore rules allow. Submodules and nested repos come back as directories
 * and are listed on their own. False when git can't list the repo.
 */
async function listRepo(
  dir: string,
  relDir: string,
  l: Listing,
): Promise<boolean> {
  const [staged, deleted, others] = await Promise.all([
    git(dir, ["ls-files", "-z", "--stage"]),
    git(dir, ["ls-files", "-z", "--deleted"]),
    git(dir, ["ls-files", "-z", "--others", "--exclude-standard"]),
  ]);
  const failed = [staged, deleted, others].find((r) => r.code !== 0);
  if (failed) {
    console.warn(
      `[files] git ls-files failed in ${dir}: ${failed.stderr.trim()}`,
    );
    return false;
  }

  const prefix = relDir ? `${relDir}/` : "";
  const gone = new Set(splitZ(deleted.stdout));
  const files = new Set<string>();
  const nested: string[] = [];

  for (const entry of splitZ(staged.stdout)) {
    const tab = entry.indexOf("\t");
    const path = entry.slice(tab + 1);
    if (gone.has(path)) continue;
    if (entry.startsWith(GITLINK_MODE)) nested.push(path);
    else files.add(path);
  }
  for (const path of splitZ(others.stdout)) {
    if (path.endsWith("/")) nested.push(path.slice(0, -1));
    else files.add(path);
  }

  for (const path of files) {
    if (full(l)) return true;
    push(l, prefix + path);
  }
  for (const path of [...new Set(nested)]) {
    if (full(l)) return true;
    await listDir(join(dir, path), prefix + path, l);
  }
  return true;
}

async function listDir(dir: string, relDir: string, l: Listing): Promise<void> {
  if (full(l)) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  if (
    entries.some((e) => e.name === ".git") &&
    (await listRepo(dir, relDir, l))
  )
    return;
  for (const e of entries) {
    if (full(l)) return;
    const childRel = relDir ? `${relDir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name))
        await listDir(join(dir, e.name), childRel, l);
    } else if (e.isFile()) {
      push(l, childRel);
    }
  }
}

/**
 * Every file under `cwd` (POSIX-relative, sorted). Inside a git repo the
 * repo's own ignore rules decide; folders outside any repo fall back to the
 * fixed {@link IGNORED_DIRS} list. Stops past `limit` and says so.
 */
export async function listFilesUnder(
  cwd: string,
  limit: number,
): Promise<ProjectFileIndex> {
  const l: Listing = { out: [], limit };
  if (!(await isWorkTree(cwd)) || !(await listRepo(cwd, "", l)))
    await listDir(cwd, "", l);
  const files = l.out.slice(0, limit).sort((a, b) => a.localeCompare(b));
  return { files, truncated: l.out.length > limit };
}
