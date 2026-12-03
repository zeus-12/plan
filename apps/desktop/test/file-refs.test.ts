import { mkdtemp, mkdir, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const roots = vi.hoisted(() => ({ project: "" }));
vi.mock("@/main/providers/claude-code/projects", () => ({
  resolveProjectCwd: async () => roots.project,
}));

import { locateFileRef } from "@/main/fs/file-refs";

let base: string;
let outside: string;

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "file-refs-"));
  roots.project = join(base, "repo");
  outside = join(base, "elsewhere");
  await mkdir(join(roots.project, "src"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(roots.project, "src", "file.ts"), "x\n");
  await writeFile(join(roots.project, "notes:12"), "x\n");
  await writeFile(join(outside, "decisions.md"), "x\n");
});

afterAll(() => rm(base, { recursive: true, force: true }));

describe("locateFileRef", () => {
  it("reads :line and :line:col off a project file", async () => {
    const abs = join(roots.project, "src", "file.ts");
    expect(await locateFileRef("enc", [`${abs}:42`])).toEqual({
      kind: "project",
      relPath: "src/file.ts",
      absPath: abs,
      line: 42,
      col: null,
    });
    expect(await locateFileRef("enc", [`${abs}:42:7`])).toMatchObject({
      line: 42,
      col: 7,
    });
  });

  it("prefers a file literally named with a colon suffix", async () => {
    const abs = join(roots.project, "notes:12");
    expect(await locateFileRef("enc", [abs])).toMatchObject({
      relPath: "notes:12",
      line: null,
    });
  });

  it("marks files outside the workspace", async () => {
    const abs = join(outside, "decisions.md");
    expect(await locateFileRef("enc", [abs])).toEqual({
      kind: "outside",
      absPath: abs,
      line: null,
      col: null,
    });
  });

  it("matches the workspace through a symlinked path", async () => {
    const real = await realpath(join(roots.project, "src", "file.ts"));
    const loc = await locateFileRef("enc", [real]);
    expect(loc).toMatchObject({ kind: "project", relPath: "src/file.ts" });
  });

  it("accepts file:// URLs and falls through to later candidates", async () => {
    const abs = join(roots.project, "src", "file.ts");
    expect(
      await locateFileRef("enc", [
        join(roots.project, "missing.ts"),
        `file://${abs}`,
      ]),
    ).toMatchObject({ relPath: "src/file.ts" });
  });

  it("returns null for directories, relative and missing paths", async () => {
    expect(await locateFileRef("enc", [roots.project])).toBeNull();
    expect(await locateFileRef("enc", ["src/file.ts"])).toBeNull();
    expect(await locateFileRef("enc", [join(base, "nope.ts:3")])).toBeNull();
  });
});
