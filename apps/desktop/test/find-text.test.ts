import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { markdownText } from "@plan/shared/lib/text/markdown-text";
import { renderPartContent } from "@/renderer/features/chat/transcript/message-list";
import {
  partFindSegments,
  resolveFindSegments,
} from "@/renderer/features/chat/transcript/find-text";
import {
  pairToolResults,
  planModel,
  transcriptRows,
} from "@/renderer/features/chat/transcript/transcript-model";
import { parseSessionJsonl } from "@/main/providers/claude-code/transcript";
import type { ConversationMessage, MessagePart } from "@/common/shared-types";
import { markupText } from "./html-text";

let n = 0;
function msg(
  role: "user" | "assistant",
  parts: MessagePart[],
  extra: Partial<ConversationMessage> = {},
): ConversationMessage {
  n++;
  return {
    uuid: `u-${n}`,
    parentUuid: null,
    parentMessageUuid: null,
    role,
    timestamp: `2026-07-11T10:00:${String(n % 60).padStart(2, "0")}.000Z`,
    parts,
    ...extra,
  };
}
const text = (t: string): MessagePart => ({ kind: "text", text: t });
const tool = (id: string, name: string, input: unknown): MessagePart => ({
  kind: "tool_use",
  id,
  tool: name,
  input,
});
const result = (id: string, output: string, isError = false): MessagePart => ({
  kind: "tool_result",
  toolUseId: id,
  output,
  isError,
  digest: `d-${id}`,
});

const MARKDOWN = [
  "# Title\n\nSome **bold**, _em_, `code` & <b>raw html</b> and a [link](https://x.dev).",
  "- one\n- two\n  - nested\n\n1. first\n2. second\n\n- [ ] todo\n- [x] done",
  "```ts\nconst a = 1 < 2 && b > 'c';\n\n// trailing\n```\n\nAfter.",
  "```\nplain fence\n```",
  "| col | other |\n|:---|---:|\n| `a|b` | 2 |\n| x | |",
  "> quote\n> more\n\n---\n\nText with footnote[^1].\n\n[^1]: The note.",
  "~~struck~~ but ~not~ this, www.example.com autolink, ![alt](/x.png)",
  "Line one  \nhard break\n\n<details><summary>s</summary>\n\nbody\n\n</details>",
  "&copy; &amp; entities &#169; and \\*escaped\\*",
];

function syntheticCorpus(): ConversationMessage[] {
  const plan = "/Users/x/.claude/plans/p.md";
  return [
    ...MARKDOWN.map((m) => msg("assistant", [text(m)])),
    msg("user", [text("<pasted_content>pasted **text**</pasted_content> hi")], {
      promptSource: "typed",
    }),
    msg("user", [
      text(
        "<command-message>x</command-message><command-name>/grill</command-name><command-args>some args</command-args>",
      ),
    ]),
    msg("user", [
      text(
        "<bash-input>ls -la</bash-input><bash-stdout>a\nb\n</bash-stdout><bash-stderr></bash-stderr>",
      ),
    ]),
    msg("user", [
      text("<local-command-stdout>line 1\nline 2</local-command-stdout>"),
    ]),
    msg("user", [text("[Request interrupted by user]")]),
    msg("user", [text("[Request interrupted by user for tool use]")]),
    msg("user", [text("Base directory for this skill: /a/b/skill\n\nbody")], {
      isMeta: true,
    }),
    msg("assistant", [{ kind: "thinking", text: "hmm\nthinking" }]),
    msg("assistant", [
      tool("t1", "Read", { file_path: "/a/b.ts" }),
      tool("t2", "Bash", { command: "ls", description: "List" }),
      tool("t3", "mcp__x__y", { query: "q" }),
    ]),
    msg("user", [result("t1", "1\tconst a"), result("t2", "out")]),
    msg("assistant", [
      tool("q1", "AskUserQuestion", {
        questions: [
          {
            question: "Pick one?",
            header: "Choice",
            options: [{ label: "A", description: "first" }, { label: "B" }],
          },
        ],
      }),
    ]),
    msg("user", [result("q1", 'User has answered: "Pick one?"="B"')]),
    msg("assistant", [
      tool("q2", "AskUserQuestion", {
        questions: [
          { question: "One?", options: [{ label: "x" }], multiSelect: true },
          { question: "Two?", options: [{ label: "y" }] },
        ],
      }),
    ]),
    msg("assistant", [
      tool("p1", "Write", { file_path: plan, content: "# Plan\n\n1. do" }),
    ]),
    msg("assistant", [
      tool("p2", "Edit", {
        file_path: plan,
        old_string: "do",
        new_string: "done",
      }),
    ]),
    msg("assistant", [
      tool("p3", "Write", { file_path: plan, content: "# Plan v2" }),
    ]),
    msg("assistant", [
      tool("s1", "SendUserFile", { files: ["/a/report.pdf"], caption: "Here" }),
      tool("s2", "SendUserFile", { files: ["/a/x.png", "/a/y.png"] }),
    ]),
    msg("user", [text("/Users/x/Desktop/shot.png")]),
    msg(
      "user",
      [
        text(
          "Continued.\n<system-reminder>x</system-reminder>\nSummary:\n1. **a**",
        ),
      ],
      { compaction: { trigger: "auto", preTokens: 232558 } },
    ),
    msg("user", [text("Continued.")], {
      compaction: { trigger: null, preTokens: null },
    }),
  ];
}

function fixtureCorpus(): ConversationMessage[] {
  const paths = process.env.FIND_TEXT_FIXTURES?.split(":").filter(Boolean);
  if (!paths) return [];
  return paths.flatMap(
    (p) => parseSessionJsonl(readFileSync(p, "utf8"), p).messages,
  );
}

function mismatches(messages: ConversationMessage[]) {
  const results = pairToolResults(messages);
  const plan = planModel(messages);
  const bad: { uuid: string; part: number; dom: string; data: string }[] = [];
  let checked = 0;
  for (const m of transcriptRows(messages)) {
    m.parts.forEach((part, i) => {
      if (part.kind === "tool_result") return;
      if (plan.hiddenParts.has(`${m.uuid}:${i}`)) return;
      const planVersionIndex =
        plan.planVersionByPart.get(`${m.uuid}:${i}`) ?? -1;
      const html = renderToStaticMarkup(
        createElement(
          Fragment,
          null,
          renderPartContent({
            part,
            message: m,
            result: part.kind === "tool_use" ? results.get(part.id) : undefined,
            terminalReady: false,
            planVersions: planVersionIndex >= 0 ? plan.planVersions : [],
            planVersionIndex,
            encoded: "test",
            planShowsBody: true,
          }),
        ),
      );
      const dom = markupText(html, "data-find-skip");
      const data = resolveFindSegments(
        partFindSegments(part, m, { plan, results }),
        markdownText,
      );
      checked++;
      if (dom !== data) bad.push({ uuid: m.uuid, part: i, dom, data });
    });
  }
  return { bad, checked };
}

describe("chat find text from data", () => {
  it("matches the rendered parts of every message kind", () => {
    const { bad, checked } = mismatches(syntheticCorpus());
    expect(checked).toBeGreaterThan(25);
    expect(bad).toEqual([]);
  });

  it("matches the rendered parts of real transcripts (FIND_TEXT_FIXTURES)", () => {
    const corpus = fixtureCorpus();
    if (corpus.length === 0) return;
    const { bad, checked } = mismatches(corpus);
    console.log(`checked ${checked} parts, ${bad.length} mismatched`);
    expect(bad.slice(0, 5)).toEqual([]);
  }, 600_000);
});
