import { describe, expect, it, vi } from "vitest";
import { countDiffLines } from "@plan/shared/lib/diff/diff";
import {
  turnFileChangesByRow,
  turnFileCounts,
} from "@/renderer/features/chat/transcript/turn-files";
import type { ConversationMessage, MessagePart } from "@/common/shared-types";

vi.mock("@plan/shared/lib/diff/diff", async (load) => {
  const real = await load<{ countDiffLines: typeof countDiffLines }>();
  return { ...real, countDiffLines: vi.fn(real.countDiffLines) };
});

let seq = 0;
const msg = (
  role: "user" | "assistant",
  parts: MessagePart[],
  extra: Partial<ConversationMessage> = {},
): ConversationMessage => ({
  uuid: `m${seq++}`,
  parentUuid: null,
  parentMessageUuid: null,
  role,
  timestamp: "2026-08-08T10:00:00.000Z",
  parts,
  ...extra,
});

const prompt = (text: string) =>
  msg("user", [{ kind: "text", text }], { promptSource: "typed" });

const say = (text: string) => msg("assistant", [{ kind: "text", text }]);

const edit = (path: string, oldText: string, newText: string) =>
  msg("assistant", [
    {
      kind: "tool_use",
      id: `t${seq++}`,
      tool: "Edit",
      input: { file_path: path, old_string: oldText, new_string: newText },
    },
  ]);

const write = (path: string, content: string) =>
  msg("assistant", [
    {
      kind: "tool_use",
      id: `t${seq++}`,
      tool: "Write",
      input: { file_path: path, content },
    },
  ]);

describe("turnFileChangesByRow", () => {
  it("folds every file a turn wrote into one strip on the turn's last row", () => {
    const items = [
      prompt("do it"),
      say("on it"),
      edit("/p/a.ts", "one\n", "ONE\n"),
      edit("/p/b.ts", "two\n", "TWO\n"),
      say("done"),
    ];

    const byRow = turnFileChangesByRow(items);

    expect([...byRow.keys()]).toEqual([4]);
    expect(byRow.get(4)!.map((f) => f.path)).toEqual(["/p/a.ts", "/p/b.ts"]);
  });

  it("merges repeat edits of one file and sums their line counts", () => {
    const items = [
      prompt("do it"),
      edit("/p/a.ts", "one\n", "ONE\n"),
      edit("/p/a.ts", "two\nthree\n", "TWO\n"),
    ];

    const files = turnFileChangesByRow(items).get(2)!;

    expect(files).toHaveLength(1);
    expect(files[0].lastOp - files[0].firstOp + 1).toBe(2);
    expect(turnFileCounts(files[0])).toEqual({ added: 2, removed: 3 });
  });

  it("counts a Write as an all-added file", () => {
    const files = turnFileChangesByRow([
      prompt("make it"),
      write("/p/new.ts", "a\nb\nc\n"),
    ]).get(1)!;

    expect(turnFileCounts(files[0])).toEqual({ added: 3, removed: 0 });
    expect(files[0].ops[files[0].firstOp]).toMatchObject({
      kind: "write",
      content: "a\nb\nc\n",
    });
  });

  it("keeps counts across a new message and recounts a rewritten tool call", () => {
    const items = [prompt("do it"), edit("/p/a.ts", "one\n", "ONE\nTWO\n")];
    const first = turnFileChangesByRow(items).get(1)![0];
    const next = turnFileChangesByRow([...items, say("done")]).get(2)![0];

    expect(turnFileCounts(first)).toEqual({ added: 2, removed: 1 });
    vi.mocked(countDiffLines).mockClear();
    expect(turnFileCounts(next)).toEqual({ added: 2, removed: 1 });
    expect(countDiffLines).not.toHaveBeenCalled();

    const rewritten = [items[0], edit("/p/a.ts", "one\n", "ONE\n")];
    expect(turnFileCounts(turnFileChangesByRow(rewritten).get(1)![0])).toEqual({
      added: 1,
      removed: 1,
    });
  });

  it("keeps turns separate and leaves file-less turns out", () => {
    const items = [
      prompt("first"),
      edit("/p/a.ts", "one\n", "ONE\n"),
      prompt("second"),
      say("just answering"),
      prompt("third"),
      edit("/p/b.ts", "two\n", "TWO\n"),
      say("done"),
    ];

    const byRow = turnFileChangesByRow(items);

    expect([...byRow.keys()]).toEqual([1, 6]);
    expect(byRow.get(6)!.map((f) => f.path)).toEqual(["/p/b.ts"]);
  });

  it("ignores plan-file writes — the plan card owns those", () => {
    const items = [
      prompt("plan it"),
      write("/Users/x/.claude/plans/thing.md", "# Plan\n"),
      say("here's the plan"),
    ];

    expect(turnFileChangesByRow(items).size).toBe(0);
  });
});
