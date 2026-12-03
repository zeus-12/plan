import { describe, expect, it } from "vitest";
import {
  bashJoins,
  parseBashBlock,
} from "@/renderer/features/chat/transcript/message-kind";

describe("parseBashBlock", () => {
  it("decodes the entities Claude Code escapes in output, as its own TUI does", () => {
    const b = parseBashBlock(
      "<bash-stdout>To github.com\n   c2ffbbf..1c2c803  main -&gt; main &amp;&amp; &lt;x&gt; &amp;lt;</bash-stdout><bash-stderr>a -&gt; b</bash-stderr>",
    );
    expect(b?.stdout).toBe(
      "To github.com\n   c2ffbbf..1c2c803  main -> main && <x> &lt;",
    );
    expect(b?.stderr).toBe("a -> b");
  });

  it("leaves the command as typed", () => {
    expect(parseBashBlock("<bash-input>echo '&gt;'</bash-input>")?.input).toBe(
      "echo '&gt;'",
    );
  });
});

describe("bashJoins", () => {
  const msg = (uuid: string, parentUuid: string | null, text: string) => ({
    uuid,
    parentUuid,
    parentMessageUuid: parentUuid,
    role: "user" as const,
    timestamp: "",
    parts: [{ kind: "text" as const, text }],
  });

  it("joins a command to the output line that names it as parent", () => {
    const joins = bashJoins([
      msg("c1", null, "<bash-input>ls</bash-input>"),
      msg(
        "o1",
        "c1",
        "<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>",
      ),
      msg("c2", "o1", "<bash-input>pwd</bash-input>"),
      msg("x", "c2", "unrelated"),
      msg(
        "o3",
        "zz",
        "<bash-stdout>b</bash-stdout><bash-stderr></bash-stderr>",
      ),
    ]);
    expect([...joins]).toEqual([
      ["c1", "below"],
      ["o1", "above"],
    ]);
  });
});
