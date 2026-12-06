import { describe, expect, it } from "vitest";
import type { ExternalApp } from "@/common/shared-types";
import {
  PLAN_APP,
  appsFor,
  resolveDefault,
} from "@/renderer/features/external-apps/external-apps-store";

const app = (id: string, kind: ExternalApp["kind"]): ExternalApp => ({
  id,
  label: id,
  kind,
  icon: null,
});
const INSTALLED = [
  app("finder", "file-manager"),
  app("preview", "viewer"),
  app("quicktime", "viewer"),
  app("cursor", "editor"),
  app("zed", "editor"),
  app("ghostty", "terminal"),
];
const file = (path: string) => ({ scope: "file", path }) as const;
const header = (isFolder: boolean) => ({ scope: "header", isFolder }) as const;
const ids = (list: ExternalApp[]) => list.map((a) => a.id);

describe("Open-in apps", () => {
  it("offers only the viewers confirmed for the target", () => {
    expect(ids(appsFor(INSTALLED, [], false))).toEqual([
      "finder",
      "cursor",
      "zed",
      "ghostty",
    ]);
    expect(ids(appsFor(INSTALLED, ["preview"], false))).toEqual([
      "finder",
      "preview",
      "cursor",
      "zed",
      "ghostty",
    ]);
  });

  it("lists Plan first only for a file the workspace holds", () => {
    expect(ids(appsFor(INSTALLED, [], true))[0]).toBe(PLAN_APP.id);
    expect(ids(appsFor(INSTALLED, [], false))).not.toContain(PLAN_APP.id);
  });
});

describe("Open-in defaults", () => {
  const all = appsFor(INSTALLED, ["preview", "quicktime"], false);
  const noViewers = appsFor(INSTALLED, [], false);

  it("starts each kind of outside file in a sensible app", () => {
    expect(resolveDefault(all, file("/a/x.png"), null, {})?.id).toBe("preview");
    expect(resolveDefault(all, file("/a/x.mp4"), null, {})?.id).toBe(
      "quicktime",
    );
    expect(resolveDefault(all, file("/a/x.mp3"), null, {})?.id).toBe(
      "quicktime",
    );
    expect(resolveDefault(noViewers, file("/a/x.ts"), null, {})?.id).toBe(
      "cursor",
    );
    expect(resolveDefault(noViewers, file("/a/Makefile"), null, {})?.id).toBe(
      "cursor",
    );
  });

  it("starts every workspace file in Plan, whatever its format", () => {
    const withPlan = appsFor(INSTALLED, ["preview", "quicktime"], true);
    for (const path of ["/a/x.png", "/a/x.mp4", "/a/x.ts", "/a/Makefile"]) {
      expect(resolveDefault(withPlan, file(path), null, {})?.id).toBe("plan");
    }
  });

  it("remembers a pick per extension only", () => {
    const picks = { png: "zed", ts: "cursor" };
    const withPlan = appsFor(INSTALLED, [], true);
    expect(resolveDefault(all, file("/a/x.png"), null, picks)?.id).toBe("zed");
    expect(resolveDefault(all, file("/a/x.jpg"), null, picks)?.id).toBe(
      "preview",
    );
    expect(resolveDefault(withPlan, file("/a/x.ts"), null, picks)?.id).toBe(
      "cursor",
    );
  });

  it("drops a Plan pick for a file outside the workspace", () => {
    expect(
      resolveDefault(noViewers, file("/a/x.ts"), null, { ts: "plan" })?.id,
    ).toBe("cursor");
  });

  it("keeps the header's pick separate from file picks", () => {
    expect(
      resolveDefault(noViewers, header(true), "ghostty", { ts: "zed" })?.id,
    ).toBe("ghostty");
    expect(
      resolveDefault(noViewers, header(true), null, { ts: "zed" })?.id,
    ).toBe("cursor");
  });

  it("falls back when the remembered viewer can't take the target", () => {
    expect(resolveDefault(noViewers, header(false), "preview", {})?.id).toBe(
      "cursor",
    );
    expect(
      resolveDefault(noViewers, file("/a/x.png"), null, { png: "preview" })?.id,
    ).toBe("cursor");
    expect(resolveDefault(all, header(false), "preview", {})?.id).toBe(
      "preview",
    );
    expect(resolveDefault([], file("/a/x.png"), null, {})).toBeNull();
  });
});
