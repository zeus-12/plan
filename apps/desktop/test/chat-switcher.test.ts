import { describe, expect, it } from "vitest";
import {
  openChatTabs,
  type ChatLocation,
} from "@/renderer/features/workspace/chat-switcher";
import {
  makeChatTab,
  makeFileTab,
  type Tab,
} from "@/renderer/features/workspace/tabs-store";
import { orderByMru, recordUse } from "@/renderer/features/workspace/mru-store";

const loc = (encoded: string, worktreeId: string | null): ChatLocation => ({
  encoded,
  projectEncoded: "proj",
  worktreeId,
  projectName: "proj",
  worktreeName: worktreeId,
});

const LOCATIONS = [loc("proj", null), loc("wt-a", "a"), loc("wt-b", "b")];
const TABS: Record<string, Tab[]> = {
  proj: [makeChatTab("s1"), makeFileTab("/x.ts")],
  "wt-a": [makeFileTab("/y.ts")],
  "wt-b": [makeChatTab("s2"), makeChatTab("s3")],
};
const tabsOf = (encoded: string) => TABS[encoded] ?? [];

describe("openChatTabs", () => {
  it("lists only chat tabs, across the working copy and every worktree", () => {
    expect(
      openChatTabs(LOCATIONS, tabsOf).map((i) => [i.id, i.worktreeId]),
    ).toEqual([
      ["chat:proj:s1", null],
      ["chat:wt-b:s2", "b"],
      ["chat:wt-b:s3", "b"],
    ]);
  });

  it("orders by cross-worktree recency once chats are visited", () => {
    const scope = "chats-test";
    recordUse(scope, "chat:proj:s1");
    recordUse(scope, "chat:wt-b:s3");
    expect(
      orderByMru(scope, openChatTabs(LOCATIONS, tabsOf), (i) => i.id).map(
        (i) => i.id,
      ),
    ).toEqual(["chat:wt-b:s3", "chat:proj:s1", "chat:wt-b:s2"]);
  });
});
