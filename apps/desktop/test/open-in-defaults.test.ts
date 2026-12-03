import { describe, expect, it } from "vitest";
import type { ExternalApp } from "@/common/shared-types";
import {
  appsFor,
  resolveDefault,
} from "@/renderer/features/external-apps/external-apps-store";

const app = (id: string, kind: ExternalApp["kind"]): ExternalApp => ({
  id,
  label: id,
  kind,
  icon: null,
});
const APPS = [
  app("finder", "file-manager"),
  app("preview", "viewer"),
  app("quicktime", "viewer"),
  app("cursor", "editor"),
  app("zed", "editor"),
  app("ghostty", "terminal"),
];
const file = (path: string) => ({ scope: "file", path }) as const;
const header = (isFolder: boolean) => ({ scope: "header", isFolder }) as const;

describe("Open-in defaults", () => {
  it("starts each kind of file in a sensible app", () => {
    expect(resolveDefault(APPS, file("/a/x.png"), null, {})?.id).toBe(
      "preview",
    );
    expect(resolveDefault(APPS, file("/a/x.mp4"), null, {})?.id).toBe(
      "quicktime",
    );
    expect(resolveDefault(APPS, file("/a/x.mp3"), null, {})?.id).toBe(
      "quicktime",
    );
    expect(resolveDefault(APPS, file("/a/x.ts"), null, {})?.id).toBe("cursor");
    expect(resolveDefault(APPS, file("/a/Makefile"), null, {})?.id).toBe(
      "cursor",
    );
  });

  it("remembers a pick per extension only", () => {
    const picks = { png: "zed" };
    expect(resolveDefault(APPS, file("/a/x.png"), null, picks)?.id).toBe("zed");
    expect(resolveDefault(APPS, file("/a/x.jpg"), null, picks)?.id).toBe(
      "preview",
    );
  });

  it("keeps the header's pick separate from file picks", () => {
    expect(
      resolveDefault(APPS, header(true), "ghostty", { ts: "zed" })?.id,
    ).toBe("ghostty");
    expect(resolveDefault(APPS, header(true), null, { ts: "zed" })?.id).toBe(
      "cursor",
    );
  });

  it("never offers a viewer for a folder", () => {
    expect(appsFor(APPS, header(true)).map((a) => a.id)).not.toContain(
      "preview",
    );
    expect(resolveDefault(APPS, header(true), "preview", {})?.id).toBe(
      "cursor",
    );
    expect(resolveDefault(APPS, header(false), "preview", {})?.id).toBe(
      "preview",
    );
  });

  it("falls back when the remembered app is gone", () => {
    const noViewers = APPS.filter((a) => a.kind !== "viewer");
    expect(
      resolveDefault(noViewers, file("/a/x.png"), null, { png: "preview" })?.id,
    ).toBe("cursor");
    expect(resolveDefault([], file("/a/x.png"), null, {})).toBeNull();
  });
});
