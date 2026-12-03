import { execFileSync } from "child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listFilesUnder } from "@/main/fs/file-listing";

let base: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "file-listing-")));
});
afterEach(() => rm(base, { recursive: true, force: true }));

async function put(rel: string, body = "x\n") {
  await mkdir(dirname(join(base, rel)), { recursive: true });
  await writeFile(join(base, rel), body);
}

function git(dir: string, ...args: string[]) {
  execFileSync("git", ["-C", join(base, dir), ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
    stdio: "ignore",
  });
}

async function repo(dir: string) {
  await mkdir(join(base, dir), { recursive: true });
  git(dir, "init", "-q");
}

describe("listFilesUnder", () => {
  it("lists a repo by its own ignore rules, not by folder name", async () => {
    await repo(".");
    await put(".gitignore", "native/.build/\n.claude/worktrees/\n");
    await put("src/a.ts");
    await put("build/entitlements.plist");
    await put("native/.build/out/obj.o");
    await put(".claude/settings.json");
    await put(".claude/worktrees/wt/src/a.ts");
    await put("untracked.md");
    git(".", "add", ".gitignore", "src", "build", ".claude/settings.json");
    git(".", "commit", "-qm", "init");

    const { files, truncated } = await listFilesUnder(base, 100);
    expect(files).toEqual([
      ".claude/settings.json",
      ".gitignore",
      "build/entitlements.plist",
      "src/a.ts",
      "untracked.md",
    ]);
    expect(truncated).toBe(false);
  });

  it("leaves out tracked files deleted from disk", async () => {
    await repo(".");
    await put("keep.ts");
    await put("gone.ts");
    git(".", "add", ".");
    git(".", "commit", "-qm", "init");
    await rm(join(base, "gone.ts"));

    expect((await listFilesUnder(base, 100)).files).toEqual(["keep.ts"]);
  });

  it("lists a nested repo by that repo's ignore rules", async () => {
    await repo(".");
    await put("root.ts");
    await repo("inner");
    await put("inner/.gitignore", "out/\n");
    await put("inner/lib.ts");
    await put("inner/out/gen.js");

    expect((await listFilesUnder(base, 100)).files).toEqual([
      "inner/.gitignore",
      "inner/lib.ts",
      "root.ts",
    ]);
  });

  it("walks a folder of repos, using the fixed list outside them", async () => {
    await put("notes.md");
    await put("node_modules/pkg/index.js");
    await put(".DS_Store");
    await repo("app");
    await put("app/.gitignore", ".build/\n");
    await put("app/main.swift");
    await put("app/.build/debug/x.o");

    expect((await listFilesUnder(base, 100)).files).toEqual([
      "app/.gitignore",
      "app/main.swift",
      "notes.md",
    ]);
  });

  it("reports truncation past the limit", async () => {
    await repo(".");
    for (let i = 0; i < 5; i++) await put(`f${i}.ts`);

    const index = await listFilesUnder(base, 3);
    expect(index.files).toHaveLength(3);
    expect(index.truncated).toBe(true);
    expect((await listFilesUnder(base, 5)).truncated).toBe(false);
  });
});
