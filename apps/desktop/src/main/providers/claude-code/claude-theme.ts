import { readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";
import { resolveWorkspaceCwd } from "@/main/worktrees/workspace";

const PLAIN_THEMES = new Set(["auto", "light", "dark"]);

async function themeIn(path: string): Promise<string | null> {
  try {
    const { theme } = JSON.parse(await readFile(path, "utf8"));
    return typeof theme === "string" ? theme : null;
  } catch {
    return null;
  }
}

/** Whether the user's Claude settings pick a colourblind, ANSI or custom theme,
 *  which following the app's light/dark would override. */
export async function hasSpecialClaudeTheme(encoded: string): Promise<boolean> {
  const cwd = await resolveWorkspaceCwd(encoded);
  const byPrecedence = await Promise.all(
    [
      join(cwd, ".claude", "settings.local.json"),
      join(cwd, ".claude", "settings.json"),
      join(homedir(), ".claude", "settings.json"),
    ].map(themeIn),
  );
  const theme = byPrecedence.find((t) => t !== null);
  return theme != null && !PLAIN_THEMES.has(theme);
}
