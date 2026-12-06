import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const planDir = mkdtempSync(join(tmpdir(), "plan-home-"));
vi.mock("@/main/store/plan-config", () => ({ PLAN_DIR: planDir }));
const cacheDir = join(planDir, "cache", "transcripts");

const names = (ext: string) => {
  try {
    return readdirSync(cacheDir).filter((n) => n.endsWith(ext));
  } catch {
    return [];
  }
};

async function cache() {
  vi.resetModules();
  return import("@/main/providers/claude-code/transcript-cache");
}

const flush = async () => {
  for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r));
};

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

describe("find text cache", () => {
  it("refuses a save that started before its chat was dropped", async () => {
    const c = await cache();
    const path = "/p/chat.jsonl";
    const { seq } = await c.loadFindText(path, "v1");
    await c.deleteSnapshots((p) => p === path);
    expect(await c.saveFindText(path, "v1", seq, [["a", "a"]])).toBe(false);
    expect(names(".find")).toEqual([]);
    expect(names(".src")).toEqual([]);

    const fresh = await c.loadFindText(path, "v1");
    expect(await c.saveFindText(path, "v1", fresh.seq, [["a", "a"]])).toBe(
      true,
    );
    expect((await c.loadFindText(path, "v1")).entries).toEqual([["a", "a"]]);
  });

  it("caps find text separately from snapshots", async () => {
    const c = await cache();
    await c.saveSnapshot({
      filePath: "/p/big.jsonl",
      bytesSeen: 1,
      tail: new Uint8Array(),
      fields: {
        sessionId: "s",
        cwd: null,
        gitBranch: null,
        title: null,
        startedAt: null,
        updatedAt: null,
      },
      messages: [],
      owner: new Map(),
      compactions: new Map(),
    });
    for (let i = 0; i < 45; i++) {
      const path = `/p/small-${i}.jsonl`;
      const { seq } = await c.loadFindText(path, "v1");
      await c.saveFindText(path, "v1", seq, [["x", "x"]]);
    }
    await flush();
    expect(names(".bin")).toHaveLength(1);
    expect(names(".find")).toHaveLength(40);
    expect(names(".src")).toHaveLength(41);
  });
});
