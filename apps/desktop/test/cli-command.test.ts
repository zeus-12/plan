import { describe, expect, it } from "vitest";
import { claudeStartCommand } from "../src/main/providers/claude-code/cli-command";

const base = {
  encoded: "-Users-x-proj",
  sessionId: "11111111-1111-1111-1111-111111111111",
  autoMode: false,
  focusView: false,
  disableAllHooks: false,
  followAppTheme: false,
};

describe("claudeStartCommand", () => {
  it("passes no --settings when nothing needs one", () => {
    expect(claudeStartCommand(base)).not.toContain("--settings");
  });

  it("turns every hook off with disableAllHooks", () => {
    expect(claudeStartCommand({ ...base, disableAllHooks: true })).toContain(
      `--settings '{"disableAllHooks":true}'`,
    );
  });

  it("lets Claude follow the terminal's light/dark", () => {
    expect(claudeStartCommand({ ...base, followAppTheme: true })).toContain(
      `--settings '{"theme":"auto"}'`,
    );
  });

  it("merges focus view and disabled hooks into one --settings", () => {
    const cmd = claudeStartCommand({
      ...base,
      focusView: true,
      disableAllHooks: true,
    });
    expect(cmd.match(/--settings/g)).toHaveLength(2);
    expect(cmd).toContain(
      `--settings '{"viewMode":"focus","disableAllHooks":true}'`,
    );
  });
});
