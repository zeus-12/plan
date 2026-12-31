import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dirs = vi.hoisted(() => ({ home: "", cwd: "" }));
vi.mock("os", async (original) => ({
  ...(await original<typeof import("os")>()),
  homedir: () => dirs.home,
}));
vi.mock("@/main/worktrees/workspace", () => ({
  resolveWorkspaceCwd: async () => dirs.cwd,
}));

import { hasSpecialClaudeTheme } from "../src/main/providers/claude-code/claude-theme";

async function saveTheme(base: string, theme: string) {
  await mkdir(join(base, ".claude"), { recursive: true });
  await writeFile(
    join(base, ".claude", "settings.json"),
    JSON.stringify({ theme }),
  );
}

describe("hasSpecialClaudeTheme", () => {
  beforeEach(async () => {
    dirs.home = await mkdtemp(join(tmpdir(), "plan-home-"));
    dirs.cwd = await mkdtemp(join(tmpdir(), "plan-cwd-"));
  });
  afterEach(async () => {
    await rm(dirs.home, { recursive: true });
    await rm(dirs.cwd, { recursive: true });
  });

  it("is false with no settings or a plain light/dark theme", async () => {
    expect(await hasSpecialClaudeTheme("x")).toBe(false);
    await saveTheme(dirs.home, "dark");
    expect(await hasSpecialClaudeTheme("x")).toBe(false);
  });

  it("is true for a colourblind or custom theme", async () => {
    await saveTheme(dirs.home, "light-daltonized");
    expect(await hasSpecialClaudeTheme("x")).toBe(true);
    await saveTheme(dirs.home, "custom:mine");
    expect(await hasSpecialClaudeTheme("x")).toBe(true);
  });

  it("lets the project's setting win over the user's", async () => {
    await saveTheme(dirs.home, "custom:mine");
    await saveTheme(dirs.cwd, "light");
    expect(await hasSpecialClaudeTheme("x")).toBe(false);
  });
});
