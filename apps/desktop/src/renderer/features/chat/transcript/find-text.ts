import { basename } from "@plan/shared/lib/path";
import type { ConversationMessage, MessagePart } from "@/common/shared-types";
import { parseAskInput, resolveAnswers } from "./ask-question";
import {
  imageOnlyPaths,
  interruptionKind,
  isRealUserTurn,
  parseBashBlock,
  parseLocalCommandOutput,
  parseTaskNotifications,
  unwrapPastedContent,
} from "./message-kind";
import { formatPlanTime } from "./plan-versions";
import { compactionMeta } from "./compaction";
import { parseSendUserFile } from "./sent-file";
import type { ToolRun } from "./tool-runs";
import {
  parseCommandInvocation,
  systemMetaHeader,
  toolHeader,
  type PlanModel,
  type ToolResult,
} from "./transcript-model";

// Mirrors a MessageList row with find open, minus `data-find-skip` subtrees;
// test/find-text.test.ts holds the two to the same characters.
export type FindSegment = string | { md: string };

export interface FindTextContext {
  plan: PlanModel;
  results: Map<string, ToolResult>;
  runOfRow: ArrayLike<number>;
  runs: ToolRun[];
  liveRunKey: string | null;
}

export function rowFindSegments(
  m: ConversationMessage,
  idx: number,
  ctx: FindTextContext,
): FindSegment[] {
  const out: FindSegment[] = [];
  const runIndex = ctx.runOfRow[idx];
  const run = runIndex >= 0 ? ctx.runs[runIndex] : null;
  if (run && idx === run.start && !isRealUserTurn(m)) {
    // A live heading shimmers and is skipped; see ToolRunHeader.
    if (run.key !== ctx.liveRunKey) out.push(run.label);
  }
  m.parts.forEach((p, i) => {
    const key = `${m.uuid}:${i}`;
    if (ctx.plan.hiddenParts.has(key) || p.kind === "tool_result") return;
    out.push(...partFindSegments(p, m, ctx));
  });
  return out;
}

export function partFindSegments(
  part: MessagePart,
  message: ConversationMessage,
  ctx: Pick<FindTextContext, "plan" | "results">,
): FindSegment[] {
  const out: FindSegment[] = [];
  const planVersionIndex =
    ctx.plan.planVersionByPart.get(
      `${message.uuid}:${message.parts.indexOf(part)}`,
    ) ?? -1;
  partSegments(part, message, ctx, planVersionIndex, out);
  return out;
}

function partSegments(
  part: MessagePart,
  message: ConversationMessage,
  ctx: Pick<FindTextContext, "plan" | "results">,
  planVersionIndex: number,
  out: FindSegment[],
): void {
  switch (part.kind) {
    case "text": {
      if (message.compaction) {
        if (message.parts.find((p) => p.kind === "text") !== part) return;
        out.push("Compacted");
        const meta = compactionMeta(message.compaction, message.timestamp);
        if (meta) out.push(meta);
        return;
      }
      let segs = textPartSegments.get(part);
      if (!segs) {
        segs = textSegments(part.text, message);
        textPartSegments.set(part, segs);
      }
      out.push(...segs);
      return;
    }
    case "thinking":
      out.push("Thought");
      return;
    case "tool_use": {
      const result = ctx.results.get(part.id);
      if (part.tool === "AskUserQuestion") {
        const questions = parseAskInput(part.input);
        if (questions) {
          askSegments(questions, result?.output, out);
          return;
        }
      }
      if (planVersionIndex >= 0) {
        const versions = ctx.plan.planVersions;
        out.push(
          "📋",
          "Plan",
          `v${planVersionIndex + 1} of ${versions.length}`,
        );
        const time = formatPlanTime(
          versions[planVersionIndex]?.timestamp ?? "",
        );
        if (time) out.push(`· ${time}`);
        // Revisions show their text, not their diff, while find is open.
        out.push({ md: versions[planVersionIndex]?.text ?? "" });
        return;
      }
      if (part.tool === "SendUserFile" && !result?.isError) {
        const call = parseSendUserFile(part.input);
        if (call) {
          if (call.files.length === 1) {
            out.push("Sent", ` ${basename(call.files[0])}`);
            if (call.caption) out.push(` ${call.caption}`);
          } else {
            out.push("Sent", ` ${call.files.length} files`);
            if (call.caption) out.push(` ${call.caption}`);
            for (const f of call.files) out.push(` ${basename(f)}`);
          }
          return;
        }
      }
      out.push(toolHeader(part.tool, part.input).verb);
      return;
    }
    case "tool_result":
      return;
  }
}

// Parts never change, and rows are rebuilt on every append.
const textPartSegments = new WeakMap<MessagePart, FindSegment[]>();

function textSegments(
  text: string,
  message: ConversationMessage,
): FindSegment[] {
  const out: FindSegment[] = [];
  if (imageOnlyPaths(text)) return out;
  const command = parseCommandInvocation(text);
  if (command) {
    out.push({
      md: command.args ? `${command.name} ${command.args}` : command.name,
    });
    return out;
  }
  const bash = parseBashBlock(text);
  if (bash) {
    if (bash.input !== null) out.push("!", bash.input.trim());
    out.push(bash.stdout?.replace(/\n+$/, "") ?? "");
    out.push(bash.stderr?.replace(/\n+$/, "") ?? "");
    return out;
  }
  if (parseLocalCommandOutput(text)) {
    out.push("Output");
    return out;
  }
  const tasks = parseTaskNotifications(text);
  if (tasks) {
    tasks.notifications.forEach(() => out.push("Task"));
    if (tasks.remainder) out.push({ md: tasks.remainder });
    return out;
  }
  const interruption = interruptionKind(text);
  if (interruption) {
    out.push(
      "Stopped",
      interruption === "tool" ? "by you, during a tool call" : "by you",
    );
    return out;
  }
  if (message.isMeta || message.promptSource === "system") {
    out.push(systemMetaHeader(text).verb);
    return out;
  }
  out.push({
    md: message.role === "user" ? unwrapPastedContent(text) : text,
  });
  return out;
}

function askSegments(
  questions: NonNullable<ReturnType<typeof parseAskInput>>,
  resultText: string | null | undefined,
  out: FindSegment[],
): void {
  const answered = resultText !== undefined;
  const resolutions =
    typeof resultText === "string" ? resolveAnswers(questions, resultText) : [];
  out.push(
    "?",
    questions.length === 1 && questions[0].header
      ? questions[0].header
      : "Question",
    answered ? "answered" : "awaiting answer",
  );
  questions.forEach((q, qi) => {
    const res = answered ? resolutions[qi] : undefined;
    if (questions.length > 1) out.push(`${qi + 1}.`);
    out.push(q.question);
    q.options.forEach((opt, oi) => {
      out.push(res?.selected.has(oi) ? "✓" : String(oi + 1), opt.label);
      if (opt.description) out.push(opt.description);
    });
    if (res?.custom) out.push("✓", "custom answer", res.custom);
  });
  if (typeof resultText === "string" && !resolutions.some((r) => r.parsed)) {
    out.push("answer", resultText);
  }
}

export function resolveFindSegments(
  segments: FindSegment[],
  markdown: (source: string) => string,
): string {
  let s = "";
  for (const seg of segments)
    s += typeof seg === "string" ? seg : markdown(seg.md);
  return s;
}
