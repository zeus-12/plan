import { mkdir, mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseByteRange } from "@/main/preview/byte-range";
import { packageRootOf } from "@/main/preview/paths";
import { previewKindOf } from "@/renderer/features/files/preview-kind";

describe("parseByteRange", () => {
  it.each([
    [null, null],
    ["bytes=0-9", { start: 0, end: 9 }],
    ["bytes=90-", { start: 90, end: 99 }],
    ["bytes=-10", { start: 90, end: 99 }],
    ["bytes=-500", { start: 0, end: 99 }],
    ["bytes=50-500", { start: 50, end: 99 }],
    ["bytes=100-", "unsatisfiable"],
    ["bytes=-0", "unsatisfiable"],
    ["bytes=9-1", null],
    ["bytes=-", null],
    ["bytes=0-1,4-5", null],
  ])("%s of 100 bytes", (header, expected) => {
    expect(parseByteRange(header, 100)).toEqual(expected);
  });
});

describe("packageRootOf", () => {
  let root: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "preview-")));
    await mkdir(join(root, "repo/site/content"), { recursive: true });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("takes the closest package.json, up to the project root", async () => {
    const repo = join(root, "repo");
    const file = join(repo, "site/content/a.mdx");
    await writeFile(join(root, "package.json"), "{}");
    expect(packageRootOf(file, repo)).toBeNull();
    await writeFile(join(repo, "package.json"), "{}");
    expect(packageRootOf(file, repo)).toBe(repo);
    await writeFile(join(repo, "site/package.json"), "{}");
    expect(packageRootOf(file, repo)).toBe(join(repo, "site"));
  });
});

describe("previewKindOf", () => {
  it.each([
    ["a.md", "markdown"],
    ["a.mdx", "mdx"],
    ["a.html", "html"],
    ["a.htm", "html"],
    ["a.tsx", null],
  ])("%s", (path, kind) => expect(previewKindOf(path)).toBe(kind));
});
