import { describe, expect, it } from "vitest";
import {
  openTabs,
  switchItemId,
  type TabLocation,
} from "@/renderer/features/workspace/open-tab-switcher";
import {
  makeChatTab,
  makeFileTab,
  type Tab,
} from "@/renderer/features/workspace/tabs-store";
import { orderByMru, recordUse } from "@/renderer/features/workspace/mru-store";

const loc = (encoded: string, worktreeId: string | null): TabLocation => ({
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

const id = (encoded: string, tab: Tab) => switchItemId(encoded, tab.id);

describe("openTabs", () => {
  it("lists every open tab, across the working copy and every worktree", () => {
    expect(
      openTabs(LOCATIONS, tabsOf).map((i) => [i.id, i.worktreeId]),
    ).toEqual([
      [id("proj", makeChatTab("s1")), null],
      [id("proj", makeFileTab("/x.ts")), null],
      [id("wt-a", makeFileTab("/y.ts")), "a"],
      [id("wt-b", makeChatTab("s2")), "b"],
      [id("wt-b", makeChatTab("s3")), "b"],
    ]);
  });

  it("keeps the same tab id apart when two worktrees both have it open", () => {
    const same = makeFileTab("/shared.ts");
    const ids = openTabs(LOCATIONS, () => [same]).map((i) => i.id);
    expect(new Set(ids).size).toBe(LOCATIONS.length);
  });

  it("orders by cross-worktree recency once tabs are visited", () => {
    const scope = "open-tabs-test";
    recordUse(scope, id("wt-a", makeFileTab("/y.ts")));
    recordUse(scope, id("wt-b", makeChatTab("s3")));
    expect(
      orderByMru(scope, openTabs(LOCATIONS, tabsOf), (i) => i.id).map(
        (i) => i.id,
      ),
    ).toEqual([
      id("wt-b", makeChatTab("s3")),
      id("wt-a", makeFileTab("/y.ts")),
      id("proj", makeChatTab("s1")),
      id("proj", makeFileTab("/x.ts")),
      id("wt-b", makeChatTab("s2")),
    ]);
  });
});
