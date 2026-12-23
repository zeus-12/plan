import { existsSync } from "fs";
import { dirname, join, sep } from "path";

export function isInside(dir: string, path: string): boolean {
  return path === dir || path.startsWith(dir + sep);
}

/** Closest folder at or above `file` with a package.json, not above `root`. */
export function packageRootOf(file: string, root: string): string | null {
  for (let dir = dirname(file); isInside(root, dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dir === root) break;
  }
  return null;
}
