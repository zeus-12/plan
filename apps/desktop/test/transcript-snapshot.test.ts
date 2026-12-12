import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const planDir = mkdtempSync(join(tmpdir(), "plan-home-"));
vi.mock("@/main/store/plan-config", () => ({ PLAN_DIR: planDir }));

const dir = mkdtempSync(join(tmpdir(), "plan-snap-"));
let n = 0;
const freshFile = () => join(dir, `s-${++n}.jsonl`);
const snapshotDir = join(planDir, "cache", "transcripts");

const line = (i: number, text: string) =>
  JSON.stringify({
    type: i % 2 ? "assistant" : "user",
    uuid: `m-${i}`,
    parentUuid: i > 0 ? `m-${i - 1}` : null,
    sessionId: "sess-1",
    cwd: "/x",
    timestamp: `2026-07-11T10:00:00.${String(i % 1000).padStart(3, "0")}Z`,
    message: {
      content: i % 2 ? [{ type: "text", text }] : text,
    },
  }) + "\n";

/** Enough lines to cross the 1MB snapshot threshold. */
function bigLog(from: number, count: number): string {
  let out = "";
  for (let i = from; i < from + count; i++) out += line(i, "x".repeat(600));
  return out;
}

function hasSnapshot(file: string): boolean {
  const id = createHash("sha1").update(file).digest("hex");
  try {
    return readdirSync(snapshotDir).includes(`${id}.bin`);
  } catch {
    return false;
  }
}

async function settledSnapshot(): Promise<void> {
  await vi.advanceTimersByTimeAsync(5500);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    let names: string[] = [];
    try {
      names = readdirSync(snapshotDir);
    } catch {
      // not created yet
    }
    if (names.some((x) => x.endsWith(".bin"))) return;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error("no snapshot written");
}

/** A fresh module instance: no in-memory fold, as after an app restart. */
async function freshReader() {
  vi.resetModules();
  return import("@/main/providers/claude-code/transcript");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("transcript snapshots", () => {
  it("restores a large fold from disk and continues from its cursor", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    await writeFile(f, bigLog(0, 2000));
    const first = await freshReader();
    await first.readSessionDelta(f);
    await settledSnapshot();

    await appendFile(f, bigLog(2000, 5));
    const reader = await freshReader();
    const parse = vi.spyOn(JSON, "parse");
    const restored = await reader.readSessionDelta(f);
    // Only the appended lines were parsed; the rest came from the snapshot.
    expect(parse.mock.calls.length).toBeLessThan(10);
    parse.mockRestore();
    const { parseSessionJsonl } = await freshReader();
    const { readFile } = await import("node:fs/promises");
    const expected = parseSessionJsonl(await readFile(f, "utf8"), f);
    expect(restored.total).toBe(expected.messages.length);
    expect(restored.messages).toEqual(expected.messages);
  });

  it("ignores a snapshot whose bytes no longer match the file", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    await writeFile(f, bigLog(0, 2000));
    await (await freshReader()).readSessionDelta(f);
    await settledSnapshot();

    // Same size class, different content: a rewrite the cursor must notice.
    await writeFile(f, bigLog(5000, 2001));
    const restored = await (await freshReader()).readSessionDelta(f);
    const { parseSessionJsonl } = await freshReader();
    const { readFile } = await import("node:fs/promises");
    const expected = parseSessionJsonl(await readFile(f, "utf8"), f);
    expect(restored.messages).toEqual(expected.messages);
    expect(restored.messages[0].uuid).toBe("m-5000");
  });

  it("waits for a streaming transcript to go quiet before saving", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    await writeFile(f, bigLog(0, 2000));
    const reader = await freshReader();
    await reader.readSessionDelta(f);
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(2000);
      await appendFile(f, bigLog(2000 + i, 1));
      await reader.readSessionDelta(f);
    }
    expect(hasSnapshot(f)).toBe(false);
    await settledSnapshot();
  });

  it("saves a transcript that never goes quiet once the max wait passes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = freshFile();
    await writeFile(f, bigLog(0, 2000));
    const reader = await freshReader();
    await reader.readSessionDelta(f);
    for (let i = 0; i < 31; i++) {
      await vi.advanceTimersByTimeAsync(2000);
      await appendFile(f, bigLog(3000 + i, 1));
      await reader.readSessionDelta(f);
    }
    await settledSnapshot();
  });
});
