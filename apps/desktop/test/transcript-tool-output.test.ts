import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseSessionJsonl,
  readSessionDelta,
  readToolOutput,
  wireMessages,
} from "@/main/providers/claude-code/transcript";
import { mergeSession } from "@/renderer/features/chat/transcript/merge-session";
import type { MessagePart } from "@/common/shared-types";

const dir = mkdtempSync(join(tmpdir(), "plan-tool-output-"));
let n = 0;
const freshFile = () => join(dir, `s-${++n}.jsonl`);

const call = (i: number, id: string, name: string, input: unknown) =>
  JSON.stringify({
    type: "assistant",
    uuid: `a-${i}`,
    parentUuid: i > 0 ? `r-${i - 1}` : null,
    timestamp: `2026-07-11T10:00:${String(i).padStart(2, "0")}.000Z`,
    message: { content: [{ type: "tool_use", id, name, input }] },
  }) + "\n";

const result = (i: number, id: string, content: unknown) =>
  JSON.stringify({
    type: "user",
    uuid: `r-${i}`,
    parentUuid: `a-${i}`,
    timestamp: `2026-07-11T10:00:${String(i).padStart(2, "0")}.500Z`,
    message: { content: [{ type: "tool_result", tool_use_id: id, content }] },
  }) + "\n";

type ResultPart = Extract<MessagePart, { kind: "tool_result" }>;
const results = (messages: { parts: MessagePart[] }[]) =>
  messages.flatMap((m) =>
    m.parts.filter((p): p is ResultPart => p.kind === "tool_result"),
  );

const BIG = "line\n".repeat(20_000);
const IMAGE = JSON.stringify([
  {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "AAAA" },
  },
]);

describe("tool output on demand", () => {
  it("keeps outputs in main except the ones a row shows inline", async () => {
    const file = freshFile();
    await writeFile(
      file,
      call(1, "t1", "Bash", { command: "cat big" }) +
        result(1, "t1", BIG) +
        call(2, "t2", "AskUserQuestion", { questions: [] }) +
        result(2, "t2", 'User has answered: "Q"="A"') +
        result(3, "orphan", "no call for this one") +
        call(4, "t4", "Read", { file_path: "/x.png" }) +
        result(4, "t4", IMAGE),
    );
    const res = await readSessionDelta(file);
    const [bash, ask, orphan, image] = results(res.messages);
    expect(bash.output).toBeNull();
    expect(ask.output).toBe('User has answered: "Q"="A"');
    expect(orphan.output).toBe("no call for this one");
    expect(image.output).toBeNull();
    expect(image.images).toBe(true);
    expect(bash.images).toBeUndefined();
    expect(await readToolOutput(file, "t1", bash.digest)).toBe(BIG);
    expect(await readToolOutput(file, "t4", image.digest)).toBe(IMAGE);
  });

  it("matches a full parse put through the same wire filter", async () => {
    const file = freshFile();
    const lines =
      call(1, "t1", "Bash", {}) +
      result(1, "t1", "one") +
      call(2, "t2", "Grep", {}) +
      result(2, "t2", [{ type: "text", text: "two" }]);
    await writeFile(file, lines.slice(0, 40));
    const first = await readSessionDelta(file);
    await writeFile(file, lines);
    const res = await readSessionDelta(file, {
      gen: first.gen,
      have: first.messages.length,
    });
    const assembled =
      res.mode === "append"
        ? first.messages.concat(res.messages)
        : res.messages;
    const full = parseSessionJsonl(await readFile(file, "utf-8"), file);
    expect(assembled).toEqual(wireMessages(full.messages));
  });

  it("refuses a digest the transcript no longer holds", async () => {
    const file = freshFile();
    await writeFile(
      file,
      call(1, "t1", "Bash", {}) + result(1, "t1", "before"),
    );
    const [before] = results((await readSessionDelta(file)).messages);
    // A rewrite (a resumed session rewrites the file) changes the result.
    await writeFile(
      file,
      call(1, "t1", "Bash", {}) + result(1, "t1", "after!"),
    );
    // Until the fold catches up, the rows on screen are the old ones.
    expect(await readToolOutput(file, "t1", before.digest)).toBe("before");
    const [after] = results((await readSessionDelta(file)).messages);
    expect(after.digest).not.toBe(before.digest);
    expect(await readToolOutput(file, "t1", before.digest)).toBeNull();
    expect(await readToolOutput(file, "t1", after.digest)).toBe("after!");
    expect(await readToolOutput(file, "missing", after.digest)).toBeNull();
  });

  it("reads a result whose fold isn't held, without loading one", async () => {
    const file = freshFile();
    await writeFile(
      file,
      call(1, "t1", "Bash", {}) +
        result(1, "t1", "first run") +
        call(2, "t1", "Bash", {}) +
        result(2, "t1", "second run"),
    );
    const [first, second] = results((await readSessionDelta(file)).messages);
    // Both rows of a repeated call id keep their own output.
    expect(await readToolOutput(file, "t1", first.digest)).toBe("first run");
    expect(await readToolOutput(file, "t1", second.digest)).toBe("second run");
    // A fresh module holds no folds: the result comes from scanning the file.
    vi.resetModules();
    const fresh = await import("@/main/providers/claude-code/transcript");
    expect(await fresh.readToolOutput(file, "t1", first.digest)).toBe(
      "first run",
    );
    expect(await fresh.readToolOutput(file, "t1", "no-such-digest")).toBeNull();
    expect(
      await fresh.readToolOutput(join(dir, "gone.jsonl"), "t1", first.digest),
    ).toBeNull();
    await expect(
      fresh.readToolOutput(dir, "t1", first.digest),
    ).rejects.toThrow();
  });

  it("an unchanged result keeps its object across a restatement", async () => {
    const file = freshFile();
    await writeFile(file, call(1, "t1", "Bash", {}) + result(1, "t1", "same"));
    const a = await readSessionDelta(file);
    await appendFile(file, "");
    const b = await readSessionDelta(file);
    const prev = { meta: a.meta, messages: a.messages };
    const next = {
      meta: b.meta,
      messages: b.messages.map((m) => ({
        ...m,
        parts: m.parts.map((p) => ({ ...p })),
      })),
    };
    expect(mergeSession(prev, next)).toBe(prev);
    const changed = {
      meta: b.meta,
      messages: next.messages.map((m) => ({
        ...m,
        parts: m.parts.map((p) =>
          p.kind === "tool_result" ? { ...p, digest: "other" } : p,
        ),
      })),
    };
    expect(mergeSession(prev, changed)).not.toBe(prev);
  });
});
