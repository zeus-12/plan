import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseSessionJsonl,
  readSessionDelta,
  readSessionMeta,
} from "@/main/providers/claude-code/transcript";

// The incremental reader keeps module-level per-file state, so every test uses
// its own file path.
const dir = mkdtempSync(join(tmpdir(), "plan-jsonl-"));
let n = 0;
const freshFile = () => join(dir, `s-${++n}.jsonl`);

const ts = (i: number) => `2026-07-11T10:00:${String(i).padStart(2, "0")}.000Z`;

const userLine = (i: number, text: string) =>
  JSON.stringify({
    type: "user",
    uuid: `u-${i}`,
    parentUuid: null,
    sessionId: "sess-1",
    cwd: "/Users/x/proj",
    timestamp: ts(i),
    message: { content: text },
  }) + "\n";

const assistantLine = (i: number, content: unknown[]) =>
  JSON.stringify({
    type: "assistant",
    uuid: `a-${i}`,
    parentUuid: `u-${i - 1}`,
    sessionId: "sess-1",
    timestamp: ts(i),
    message: { content },
  }) + "\n";

describe("readSessionDelta", () => {
  it("incremental appends assemble the same session as a full parse", async () => {
    const file = freshFile();
    const chunks = [
      userLine(1, "héllo 🎉 start"),
      assistantLine(2, [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: "yes — é" },
      ]),
      userLine(3, "next"),
      assistantLine(4, [
        { type: "tool_use", id: "t1", name: "Bash", input: { cmd: "ls" } },
      ]),
    ];

    await writeFile(file, chunks[0]);
    let res = await readSessionDelta(file);
    expect(res.mode).toBe("full");
    let assembled = res.messages;
    let cursor = { gen: res.gen, have: assembled.length };

    for (const chunk of chunks.slice(1)) {
      // Split each append mid-chunk so a read can land inside a line (and
      // inside the multibyte chars above).
      const buf = Buffer.from(chunk, "utf-8");
      const mid = Math.floor(buf.length / 2);
      await appendFile(file, buf.subarray(0, mid));
      res = await readSessionDelta(file, cursor);
      expect(res.mode).toBe("append");
      assembled = assembled.concat(res.messages);
      cursor = { gen: res.gen, have: assembled.length };

      await appendFile(file, buf.subarray(mid));
      res = await readSessionDelta(file, cursor);
      expect(res.mode).toBe("append");
      assembled = assembled.concat(res.messages);
      cursor = { gen: res.gen, have: assembled.length };
    }

    const full = parseSessionJsonl(await readFile(file, "utf-8"), file);
    expect(assembled).toEqual(full.messages);
    expect(res.meta).toEqual(full.meta);
    expect(res.total).toBe(full.messages.length);
  });

  it("append mode returns only the new messages under a stable gen", async () => {
    const file = freshFile();
    await writeFile(file, userLine(1, "one"));
    const first = await readSessionDelta(file);
    expect(first.mode).toBe("full");
    expect(first.messages).toHaveLength(1);

    await appendFile(file, assistantLine(2, [{ type: "text", text: "two" }]));
    const second = await readSessionDelta(file, {
      gen: first.gen,
      have: 1,
    });
    expect(second.gen).toBe(first.gen);
    expect(second.mode).toBe("append");
    expect(second.messages).toHaveLength(1);
    expect(second.messages[0].uuid).toBe("a-2");
    expect(second.total).toBe(2);
  });

  it("a stale gen gets a full restatement", async () => {
    const file = freshFile();
    await writeFile(file, userLine(1, "one") + userLine(2, "two"));
    const res = await readSessionDelta(file, { gen: 999_999, have: 1 });
    expect(res.mode).toBe("full");
    expect(res.messages).toHaveLength(2);
  });

  it("a rewritten tail resets the fold (streaming tool_use completion)", async () => {
    const file = freshFile();
    const partial = assistantLine(2, [
      { type: "tool_use", id: "t1", name: "ExitPlanMode", input: {} },
    ]);
    await writeFile(file, userLine(1, "go") + partial);
    const first = await readSessionDelta(file);
    expect(first.messages).toHaveLength(2);
    const toolPart = first.messages[1].parts[0];
    expect(toolPart.kind === "tool_use" && toolPart.input).toEqual({});

    // Claude truncates the partial line and rewrites it with the full input —
    // the file GROWS, so only the tail-overlap check can catch it.
    const complete = assistantLine(2, [
      {
        type: "tool_use",
        id: "t1",
        name: "ExitPlanMode",
        input: { plan: "the actual plan text" },
      },
    ]);
    await writeFile(file, userLine(1, "go") + complete);

    const second = await readSessionDelta(file, {
      gen: first.gen,
      have: first.messages.length,
    });
    expect(second.gen).not.toBe(first.gen);
    expect(second.mode).toBe("full");
    const rewritten = second.messages[1].parts[0];
    expect(rewritten.kind === "tool_use" && rewritten.input).toEqual({
      plan: "the actual plan text",
    });
  });

  it("a shrunken file resets the fold", async () => {
    const file = freshFile();
    await writeFile(file, userLine(1, "one") + userLine(2, "two"));
    const first = await readSessionDelta(file);
    expect(first.messages).toHaveLength(2);

    await writeFile(file, userLine(1, "one"));
    const second = await readSessionDelta(file, {
      gen: first.gen,
      have: 2,
    });
    expect(second.gen).not.toBe(first.gen);
    expect(second.mode).toBe("full");
    expect(second.messages).toHaveLength(1);
  });

  it("a trailing partial line is held back until its newline arrives", async () => {
    const file = freshFile();
    const line = userLine(1, "complete me");
    await writeFile(file, line.slice(0, 20)); // no newline yet
    const first = await readSessionDelta(file);
    expect(first.messages).toHaveLength(0);

    await appendFile(file, line.slice(20));
    const second = await readSessionDelta(file, {
      gen: first.gen,
      have: 0,
    });
    expect(second.mode).toBe("append");
    expect(second.messages).toHaveLength(1);
    expect(second.messages[0].uuid).toBe("u-1");
  });
});

describe("readSessionMeta", () => {
  it("tracks appends incrementally and matches the full parse", async () => {
    const file = freshFile();
    await writeFile(file, userLine(1, "one"));
    let meta = await readSessionMeta(file);
    expect(meta.messageCount).toBe(1);
    expect(meta.cwd).toBe("/Users/x/proj");

    await appendFile(
      file,
      assistantLine(2, [{ type: "text", text: "two" }]) + userLine(3, "three"),
    );
    meta = await readSessionMeta(file);
    const full = parseSessionJsonl(await readFile(file, "utf-8"), file);
    expect(meta.messageCount).toBe(full.meta.messageCount);
    expect(meta.updatedAt).toBe(full.meta.updatedAt);
    expect(meta.startedAt).toBe(full.meta.startedAt);
  });

  it("recovers exact counts after a same-or-larger-size rewrite", async () => {
    const file = freshFile();
    await writeFile(file, userLine(1, "one") + userLine(2, "two"));
    expect((await readSessionMeta(file)).messageCount).toBe(2);

    // Rewrite with different content but MORE bytes — the old shrink-only
    // check missed this; the tail-overlap check must catch it.
    await writeFile(
      file,
      userLine(1, "one") + userLine(2, "two, but rewritten longer"),
    );
    const meta = await readSessionMeta(file);
    expect(meta.messageCount).toBe(2);
  });
});

describe("parseSessionJsonl stop reasons", () => {
  it("carries an assistant line's stop_reason and leaves user lines without one", () => {
    const line = (type: string, i: number, message: object) =>
      JSON.stringify({ type, uuid: `x-${i}`, timestamp: ts(i), message });
    const raw = [
      line("user", 0, { content: "go" }),
      line("assistant", 1, {
        content: [{ type: "text", text: "Looking" }],
        stop_reason: "tool_use",
      }),
      line("assistant", 2, {
        content: [{ type: "text", text: "Done" }],
        stop_reason: "end_turn",
      }),
      line("assistant", 3, { content: [{ type: "text", text: "Old" }] }),
    ].join("\n");
    const { messages } = parseSessionJsonl(raw, "/tmp/s.jsonl");
    expect(messages.map((m) => m.stopReason)).toEqual([
      undefined,
      "tool_use",
      "end_turn",
      undefined,
    ]);
  });
});

describe("parseSessionJsonl mid-turn messages", () => {
  const raw = [
    {
      type: "user",
      uuid: "u0",
      parentUuid: null,
      timestamp: ts(0),
      promptSource: "typed",
      message: { content: "fix it" },
    },
    {
      type: "assistant",
      uuid: "a1",
      parentUuid: "u0",
      timestamp: ts(1),
      message: {
        content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }],
      },
    },
    {
      type: "user",
      uuid: "r2",
      parentUuid: "a1",
      timestamp: ts(2),
      message: {
        content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
      },
    },
    {
      type: "attachment",
      uuid: "q3",
      parentUuid: "r2",
      timestamp: ts(3),
      attachment: {
        type: "queued_command",
        prompt: "btw files dont show up",
        commandMode: "prompt",
        origin: { kind: "human" },
        humanTurn: true,
      },
    },
    {
      type: "attachment",
      uuid: "q4",
      parentUuid: "q3",
      timestamp: ts(4),
      attachment: {
        type: "queued_command",
        prompt: [
          { type: "text", text: "[Image #2] and this" },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "AAAA" },
          },
        ],
        commandMode: "prompt",
        origin: { kind: "human" },
        humanTurn: true,
      },
    },
    {
      type: "attachment",
      uuid: "q5",
      parentUuid: "q4",
      timestamp: ts(5),
      attachment: {
        type: "queued_command",
        prompt:
          "<task-notification>\n<status>completed</status>\n</task-notification>",
        commandMode: "task-notification",
        origin: { kind: "task-notification" },
      },
    },
    {
      type: "attachment",
      uuid: "q6",
      parentUuid: "q5",
      timestamp: ts(6),
      attachment: {
        type: "queued_command",
        prompt: "peer note",
        commandMode: "prompt",
        origin: { kind: "peer" },
        isMeta: true,
      },
    },
    {
      type: "assistant",
      uuid: "a7",
      parentUuid: "q6",
      timestamp: ts(7),
      message: { content: [{ type: "text", text: "on it" }] },
    },
  ]
    .map((l) => JSON.stringify(l))
    .join("\n");

  it("shows a message the human sent while Claude was working, in order, as theirs", () => {
    const { messages, meta } = parseSessionJsonl(raw, "/tmp/s.jsonl");
    expect(messages.map((m) => m.uuid)).toEqual([
      "u0",
      "a1",
      "r2",
      "q3",
      "q4",
      "a7",
    ]);
    const [q3, q4] = [messages[3], messages[4]];
    expect(q3).toMatchObject({
      role: "user",
      timestamp: ts(3),
      parts: [{ kind: "text", text: "btw files dont show up" }],
    });
    expect(q3.promptSource).toBeUndefined();
    expect(q4.parts).toEqual([{ kind: "text", text: "[Image #2] and this" }]);
    expect(messages[5].parentMessageUuid).toBe("q4");
    expect(meta.messageCount).toBe(6);
  });
});

describe("parseSessionJsonl compaction", () => {
  const boundary = (meta: unknown) =>
    JSON.stringify({
      type: "system",
      subtype: "compact_boundary",
      uuid: "b-1",
      parentUuid: null,
      timestamp: ts(2),
      compactMetadata: meta,
    }) + "\n";
  const summary = (parentUuid: string) =>
    JSON.stringify({
      type: "user",
      uuid: "s-1",
      parentUuid,
      isCompactSummary: true,
      isVisibleInTranscriptOnly: true,
      timestamp: ts(2),
      message: { content: "This session is being continued…\nSummary:\n1. x" },
    }) + "\n";

  it("attaches the boundary's trigger and token count to the summary", () => {
    const raw =
      userLine(1, "hi") +
      boundary({ trigger: "auto", preTokens: 232558, durationMs: 33858 }) +
      summary("b-1") +
      userLine(3, "next");
    const { messages } = parseSessionJsonl(raw, "/x.jsonl");
    expect(messages.map((m) => m.compaction)).toEqual([
      undefined,
      { trigger: "auto", preTokens: 232558 },
      undefined,
    ]);
  });

  it("marks a summary whose boundary is missing, without inventing its metadata", () => {
    const { messages } = parseSessionJsonl(summary("gone"), "/x.jsonl");
    expect(messages[0].compaction).toEqual({ trigger: null, preTokens: null });
  });
});
