import { lastSegment } from "@plan/shared/lib/path";
import { cachedPrTitle } from "@/renderer/features/pr/pr-store";
import type { Tab } from "./tabs-store";

export function tabTitle(
  tab: Tab,
  encoded: string,
  chatTitle: (sessionId: string) => string,
): string {
  switch (tab.kind) {
    case "chat":
      return chatTitle(tab.sessionId);
    case "scratch":
      return "Scratchpad";
    case "semantic":
      return `Semantic · ${lastSegment(tab.path)}`;
    case "pr": {
      const title = cachedPrTitle(encoded, tab.subPath, tab.number);
      return title ? `#${tab.number} ${title}` : `PR #${tab.number}`;
    }
    case "file":
    case "diff":
      return lastSegment(tab.path);
  }
}

export function tabDetail(tab: Tab): string {
  switch (tab.kind) {
    case "chat":
      return "Chat";
    case "scratch":
      return "Scratchpad";
    case "semantic":
      return "Semantic diff";
    case "diff":
      return tab.staged ? "Diff · staged" : "Diff";
    case "pr":
      return `PR #${tab.number}`;
    case "file":
      return tab.path;
  }
}
