import { describe, expect, it } from "vitest";
import { replyMetaByRow } from "@/renderer/features/chat/transcript/reply-meta";
import type { ConversationMessage, MessagePart } from "@/common/shared-types";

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
const tool = () =>
  msg("assistant", [
    { kind: "tool_use", id: `t${seq++}`, tool: "Bash", input: {} },
  ]);
const textOf = (m: ConversationMessage) =>
  m.parts.map((p) => (p.kind === "text" ? p.text : "")).join("");

describe("replyMetaByRow", () => {
  it("gives every assistant turn a meta row, not only the newest", () => {
    const items = [prompt("a"), say("one"), prompt("b"), say("two")];
    expect([...replyMetaByRow(items, textOf)]).toEqual([
      [3, "two"],
      [1, "one"],
    ]);
  });

  it("anchors on the turn's last row and copies its last prose", () => {
    const items = [prompt("a"), say("first"), say("last"), tool(), prompt("b")];
    expect([...replyMetaByRow(items, textOf)]).toEqual([[3, "last"]]);
  });

  it("skips turns with no prose", () => {
    const items = [prompt("a"), tool(), prompt("b"), say("x")];
    expect([...replyMetaByRow(items, textOf)]).toEqual([[3, "x"]]);
  });

  it("covers a reply before the first prompt", () => {
    expect([...replyMetaByRow([say("hi"), prompt("a")], textOf)]).toEqual([
      [0, "hi"],
    ]);
  });
});
