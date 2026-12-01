import { describe, expect, it } from "vitest";
import {
  parseProjectAnnotations,
  scopedView,
  withoutScope,
  type ChatAnnotation,
  type ProjectAnnotations,
  type StoredAnnotation,
} from "@/renderer/features/comments/annotation-store";

const chatComment = (id: string, comment: string): ChatAnnotation => ({
  id,
  start: { messageUuid: `m-${id}`, partIndex: 0, offset: 0 },
  end: { messageUuid: `m-${id}`, partIndex: 0, offset: 5 },
  selectedText: `text ${id}`,
  comment,
});

const fileComment = (id: string, comment: string): StoredAnnotation => ({
  id,
  selectedText: `code ${id}`,
  startOffset: 0,
  endOffset: 4,
  comment,
  side: "right",
  context: { filePath: "src/a.ts", startLine: 1, endLine: 1 },
  target: { kind: "file", path: "src/a.ts" },
});

const state: ProjectAnnotations = {
  byFile: {},
  byProjectFile: { "src/a.ts": [fileComment("f1", "file note")] },
  pr: {},
  chat: {
    chatA: [chatComment("a1", "note in A")],
    chatB: [chatComment("b1", "note in B")],
  },
};

describe("chat comments are scoped to their chat", () => {
  it("a chat sees shared comments plus only its own chat comments", () => {
    const view = scopedView("wt", state, "chatA");
    expect(view.totalComments).toBe(2);
    expect(view.comments.map((c) => c.id)).toEqual(["f1", "a1"]);
    expect(view.composedMessage).toContain("note in A");
    expect(view.composedMessage).toContain("file note");
    expect(view.composedMessage).not.toContain("note in B");
    expect(view.comments[1].target).toEqual({
      kind: "chat",
      sessionId: "chatA",
    });
  });

  it("a brand-new chat sees only the shared comments", () => {
    const view = scopedView("wt", state, "chatNew");
    expect(view.comments.map((c) => c.id)).toEqual(["f1"]);
  });

  it("no chat in scope sees only the shared comments", () => {
    const view = scopedView("wt", state, null);
    expect(view.comments.map((c) => c.id)).toEqual(["f1"]);
  });

  it("clearing a chat's scope keeps every other chat's comments", () => {
    const after = withoutScope(state, "chatA");
    expect(after.byProjectFile).toEqual({});
    expect(after.chat).toEqual({ chatB: state.chat.chatB });
  });
});

describe("persisted comments", () => {
  it("round-trip through storage unchanged", () => {
    expect(parseProjectAnnotations(JSON.stringify(state))).toEqual(state);
  });

  it("regroup a flat list from an older build by the chat each recorded", () => {
    const legacy = {
      chat: [
        { ...chatComment("a1", "x"), target: { kind: "chat", sessionId: "A" } },
        { ...chatComment("b1", "y"), target: { kind: "chat", sessionId: "B" } },
        { ...chatComment("a2", "z"), target: { kind: "chat", sessionId: "A" } },
        chatComment("orphan", "no chat recorded"),
      ],
    };
    const parsed = parseProjectAnnotations(JSON.stringify(legacy));
    expect(parsed.chat).toEqual({
      A: [chatComment("a1", "x"), chatComment("a2", "z")],
      B: [chatComment("b1", "y")],
    });
  });
});
