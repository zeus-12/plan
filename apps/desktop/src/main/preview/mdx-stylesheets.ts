import { join } from "path";
import { git } from "@/main/git/git-exec";
import { createJsonStore } from "@/main/store/json-store";

/** Package key → its preview stylesheet, relative to the package root. */
const store = createJsonStore<Record<string, string>>(
  "mdx-stylesheets.json",
  (raw) =>
    Object.fromEntries(
      Object.entries(raw && typeof raw === "object" ? raw : {}).filter(
        (e): e is [string, string] => typeof e[1] === "string",
      ),
    ),
);

/** The same package in any worktree of a repo gets the same key. */
async function packageKey(packageRoot: string): Promise<string> {
  const r = await git(packageRoot, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--show-prefix",
  ]);
  if (r.code !== 0) return packageRoot;
  const [commonDir, prefix = ""] = r.stdout.split("\n");
  return join(commonDir, prefix);
}

export async function getMdxStylesheet(
  packageRoot: string,
): Promise<string | null> {
  const [all, key] = await Promise.all([store.load(), packageKey(packageRoot)]);
  return all[key] ?? null;
}

export async function setMdxStylesheet(
  packageRoot: string,
  stylesheet: string | null,
): Promise<void> {
  const [all, key] = await Promise.all([store.load(), packageKey(packageRoot)]);
  if (stylesheet === null) delete all[key];
  else all[key] = stylesheet;
  store.scheduleWrite();
}
