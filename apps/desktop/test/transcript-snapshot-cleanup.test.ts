import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const planDir = mkdtempSync(join(tmpdir(), "plan-home-"));
vi.mock("@/main/store/plan-config", () => ({ PLAN_DIR: planDir }));

const root = mkdtempSync(join(tmpdir(), "plan-cleanup-"));
const snapshotDir = join(planDir, "cache", "transcripts");
let n = 0;

function freshFile(folder = "proj"): string {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  return join(dir, `s-${++n}.jsonl`);
}

const line = (i: number) =>
  JSON.stringify({
    type: i % 2 ? "assistant" : "user",
    uuid: `m-${i}`,
    parentUuid: i > 0 ? `m-${i - 1}` : null,
    sessionId: "sess-1",
    cwd: "/x",
    timestamp: "2026-07-11T10:00:00.000Z",
    message: { content: "x".repeat(600) },
  }) + "\n";

function bigLog(): string {
  let out = "";
  for (let i = 0; i < 2000; i++) out += line(i);
  return out;
}

function snapshotNames(): string[] {
  try {
    return readdirSync(snapshotDir).sort();
  } catch {
    return [];
  }
}

async function flushIo(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
}

async function untilSnapshots(count: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(5500);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (snapshotNames().filter((x) => x.endsWith(".bin")).length === count)
      return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`expected ${count} snapshots, have ${snapshotNames()}`);
}

async function freshModules() {
  vi.resetModules();
  return {
    transcript: await import("@/main/providers/claude-code/transcript"),
    cache: await import("@/main/providers/claude-code/transcript-cache"),
  };
}

async function snapshotted(file: string) {
  const mods = await freshModules();
  await writeFile(file, bigLog());
  await mods.transcript.readSessionDelta(file);
  await untilSnapshots(1);
  await flushIo();
  return mods;
}

afterEach(async () => {
  vi.useRealTimers();
  await rm(snapshotDir, { recursive: true, force: true });
});

describe("transcript snapshot cleanup", () => {
  it("writes a .src beside each .bin naming its source", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    await snapshotted(f);
    const names = snapshotNames();
    expect(names.filter((x) => x.endsWith(".bin"))).toHaveLength(1);
    const id = names[0].slice(0, -4);
    expect(names).toEqual([`${id}.bin`, `${id}.src`]);
  });

  it("drop removes the snapshot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    const { transcript } = await snapshotted(f);
    expect(snapshotNames()).toHaveLength(2);
    await transcript.dropTranscripts((p) => p === f);
    expect(snapshotNames()).toEqual([]);
  });

  it("a pending snapshot timer can't resurrect a dropped snapshot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    const { transcript } = await freshModules();
    await writeFile(f, bigLog());
    await transcript.readSessionDelta(f);
    await transcript.dropTranscripts((p) => p === f);
    await vi.advanceTimersByTimeAsync(6000);
    await flushIo();
    expect(snapshotNames()).toEqual([]);
  });

  it("a save already queued or writing is deleted after it lands", async () => {
    const f = freshFile();
    const { cache } = await freshModules();
    const save = cache.saveSnapshot({
      filePath: f,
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
    const drop = cache.deleteSnapshots((p) => p === f);
    await Promise.all([save, drop]);
    await flushIo();
    expect(snapshotNames()).toEqual([]);
  });

  it("a read in flight during the drop keeps no state to snapshot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    const { transcript } = await freshModules();
    await writeFile(f, bigLog());
    const read = transcript.readSessionDelta(f);
    const drop = transcript.dropTranscripts((p) => p === f);
    const delta = await read;
    await drop;
    expect(delta.total).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(6000);
    await flushIo();
    expect(snapshotNames()).toEqual([]);
  });

  it("drops every session under a folder and leaves others alone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const a1 = freshFile("wt-a");
    const a2 = freshFile("wt-a");
    const b = freshFile("wt-ab");
    const { transcript } = await freshModules();
    for (const f of [a1, a2, b]) {
      await writeFile(f, bigLog());
      await transcript.readSessionDelta(f);
    }
    await untilSnapshots(3);
    await flushIo();
    expect(snapshotNames()).toHaveLength(6);

    const prefix = join(root, "wt-a") + sep;
    await transcript.dropTranscripts((p) => p.startsWith(prefix));
    const { cache } = await freshModules();
    expect(await cache.loadSnapshot(a1)).toBeNull();
    expect(await cache.loadSnapshot(a2)).toBeNull();
    expect(await cache.loadSnapshot(b)).not.toBeNull();
    expect(snapshotNames()).toHaveLength(2);
  });

  it("the launch sweep removes orphans and debris, keeps live snapshots", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const live = freshFile();
    const gone = freshFile();
    const { transcript } = await freshModules();
    for (const f of [live, gone]) {
      await writeFile(f, bigLog());
      await transcript.readSessionDelta(f);
    }
    await untilSnapshots(2);
    await flushIo();
    expect(snapshotNames()).toHaveLength(4);

    await rm(gone);
    const stray = "0".repeat(40);
    await writeFile(join(snapshotDir, `${stray}.bin`), "no sidecar");
    await writeFile(join(snapshotDir, `${"1".repeat(40)}.src`), live);
    await writeFile(join(snapshotDir, `${stray}.bin.99999999.tmp`), "torn");

    const { cache } = await freshModules();
    await cache.sweepSnapshots();
    await flushIo();
    expect(await cache.loadSnapshot(live)).not.toBeNull();
    expect(await cache.loadSnapshot(gone)).toBeNull();
    expect(snapshotNames()).toHaveLength(2);
  });
});
