import { basename } from "@plan/shared/lib/path";
import type { ConversationMessage, MessagePart } from "@/common/shared-types";
import { parseAskInput } from "./ask-question";
import {
  isPlanFilePath,
  parsePlanInput,
  type PlanVersionInfo,
} from "./plan-versions";
import { parseSendUserFile } from "./sent-file";

export interface ToolResult {
  output: string;
  isError?: boolean;
}

export function truncate(s: string, n: number) {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

function previewInput(input: unknown): string {
  if (input == null) return "";
  if (typeof input === "string") return truncate(input, 160);
  if (typeof input === "object") {
    const obj = input as Record<string, unknown>;
    if (typeof obj.file_path === "string") return obj.file_path;
    if (typeof obj.path === "string") return obj.path;
    if (typeof obj.command === "string") return truncate(obj.command, 160);
    if (typeof obj.pattern === "string") return obj.pattern;
    if (typeof obj.query === "string") return obj.query;
    if (typeof obj.url === "string") return obj.url;
    if (typeof obj.prompt === "string") return truncate(obj.prompt, 160);
  }
  try {
    return truncate(JSON.stringify(input), 160);
  } catch {
    return "";
  }
}

export function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

// The plans-dir path a Write/Edit/MultiEdit targets, or null if not one.
export function planFilePath(p: MessagePart): string | null {
  if (p.kind !== "tool_use") return null;
  if (p.tool !== "Write" && p.tool !== "Edit" && p.tool !== "MultiEdit")
    return null;
  const fp = (p.input as { file_path?: unknown } | null)?.file_path;
  return typeof fp === "string" && isPlanFilePath(fp) ? fp : null;
}

// Apply one Edit op exactly as the Edit tool does (first occurrence, or all).
function applyEdit(
  content: string,
  oldStr: string,
  newStr: string,
  replaceAll: boolean,
): string {
  if (!oldStr) return content;
  if (replaceAll) return content.split(oldStr).join(newStr);
  const idx = content.indexOf(oldStr);
  return idx === -1
    ? content
    : content.slice(0, idx) + newStr + content.slice(idx + oldStr.length);
}

// Read → ("Read", "file.ts"), Bash → ("Ran", "<description>"); other tools
// fall back to the tool name and a generic input preview.
export function toolHeader(
  tool: string,
  input: unknown,
): { verb: string; target: string } {
  const obj =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const fp = asStr(obj.file_path);
  switch (tool) {
    case "Read":
      return { verb: "Read", target: fp ? basename(fp) : "" };
    case "Edit":
    case "MultiEdit":
      return { verb: "Edit", target: fp ? basename(fp) : "" };
    case "Write":
      return { verb: "Write", target: fp ? basename(fp) : "" };
    case "Bash":
      return {
        verb: "Ran",
        target: asStr(obj.description) || truncate(asStr(obj.command), 120),
      };
    case "Grep":
      return { verb: "Grep", target: asStr(obj.pattern) };
    case "Glob":
      return { verb: "Glob", target: asStr(obj.pattern) };
    case "Skill":
      return { verb: "Skill", target: asStr(obj.skill) };
    case "SendUserFile": {
      const call = parseSendUserFile(input);
      if (!call) return { verb: tool, target: previewInput(input) };
      return {
        verb: "Sent",
        target:
          call.files.length === 1
            ? basename(call.files[0])
            : `${call.files.length} files`,
      };
    }
    default:
      return { verb: tool, target: previewInput(input) };
  }
}

// A typed slash command echoes as `<command-name>`/`<command-args>` tag soup;
// the CLI shows it as `/name args`, and so does the transcript.
export function parseCommandInvocation(
  text: string,
): { name: string; args: string } | null {
  const nameMatch = text.match(/<command-name>([\s\S]*?)<\/command-name>/);
  if (!nameMatch) return null;
  const argsMatch = text.match(/<command-args>([\s\S]*?)<\/command-args>/);
  const name = nameMatch[1].trim();
  return {
    name: name.startsWith("/") ? name : `/${name}`,
    args: argsMatch ? argsMatch[1].trim() : "",
  };
}

// Harness-injected turns render like a tool call; the verb comes from the
// body and falls back to "System", so a mislabel can't hide content.
export function systemMetaHeader(text: string): {
  verb: string;
  target: string;
} {
  const t = text.trimStart();
  if (/^#\s*Autonomous loop/i.test(t) || t.includes("Autonomous loop tick")) {
    return { verb: "Autonomous loop", target: "wakeup tick" };
  }
  const skill = t.match(/^Base directory for this skill:\s*(.+)$/m);
  if (skill) {
    const slug = skill[1].trim().split("/").filter(Boolean).pop() ?? "skill";
    return { verb: "Ran skill", target: slug };
  }
  return { verb: "System", target: "" };
}

// tool_result → its tool_use (by id), so results render inside their block.
export function pairToolResults(
  messages: ConversationMessage[],
): Map<string, ToolResult> {
  const map = new Map<string, ToolResult>();
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.kind === "tool_result") {
        map.set(p.toolUseId, { output: p.output, isError: p.isError });
      }
    }
  }
  return map;
}

// The transcript's rows: result-only messages render inside their tool_use.
export function transcriptRows(
  messages: ConversationMessage[],
): ConversationMessage[] {
  return messages.filter(
    (m) => !m.parts.every((p) => p.kind === "tool_result"),
  );
}

export interface PlanModel {
  planVersions: PlanVersionInfo[];
  // `<uuid>:<partIndex>` of the part a version's card renders at.
  planVersionByPart: Map<string, number>;
  // Edit/MultiEdit/ExitPlanMode parts the plan card subsumes.
  hiddenParts: Set<string>;
}

// Each plan-file Write is a revision and Edits fold into the latest one; with
// no plan-file writes, ExitPlanMode's own content is all there is.
export function planModel(messages: ConversationMessage[]): PlanModel {
  const versions: PlanVersionInfo[] = [];
  const byPart = new Map<string, number>();
  const hidden = new Set<string>();

  const hasPlanWrites = messages.some((m) =>
    m.parts.some(
      (p) => p.kind === "tool_use" && p.tool === "Write" && planFilePath(p),
    ),
  );

  if (!hasPlanWrites) {
    for (const m of messages) {
      m.parts.forEach((p, i) => {
        if (p.kind !== "tool_use" || p.tool !== "ExitPlanMode") return;
        const text = parsePlanInput(p.input);
        if (text === null) return;
        byPart.set(`${m.uuid}:${i}`, versions.length);
        versions.push({ text, timestamp: m.timestamp });
      });
    }
    return {
      planVersions: versions,
      planVersionByPart: byPart,
      hiddenParts: hidden,
    };
  }

  const content = new Map<string, string>();
  const lastVersion = new Map<string, number>();
  for (const m of messages) {
    m.parts.forEach((p, i) => {
      const key = `${m.uuid}:${i}`;
      if (p.kind === "tool_use" && p.tool === "ExitPlanMode") {
        hidden.add(key);
        return;
      }
      const path = planFilePath(p);
      if (!path || p.kind !== "tool_use") return;
      const input = (p.input ?? {}) as Record<string, unknown>;
      if (p.tool === "Write") {
        const text = asStr(input.content);
        content.set(path, text);
        byPart.set(key, versions.length);
        lastVersion.set(path, versions.length);
        versions.push({ text, timestamp: m.timestamp });
        return;
      }
      let text = content.get(path) ?? "";
      if (p.tool === "Edit") {
        text = applyEdit(
          text,
          asStr(input.old_string),
          asStr(input.new_string),
          input.replace_all === true,
        );
      } else {
        const edits = Array.isArray(input.edits) ? input.edits : [];
        for (const e of edits) {
          const eo = (e ?? {}) as Record<string, unknown>;
          text = applyEdit(
            text,
            asStr(eo.old_string),
            asStr(eo.new_string),
            eo.replace_all === true,
          );
        }
      }
      content.set(path, text);
      const vi = lastVersion.get(path);
      if (vi !== undefined) versions[vi] = { ...versions[vi], text };
      hidden.add(key);
    });
  }
  return {
    planVersions: versions,
    planVersionByPart: byPart,
    hiddenParts: hidden,
  };
}

// Whether a part renders as its own card (plan, question, delivered file).
export function isCardPart(
  plan: PlanModel,
  results: Map<string, ToolResult>,
  m: ConversationMessage,
  i: number,
  p: MessagePart,
): boolean {
  const key = `${m.uuid}:${i}`;
  if (plan.hiddenParts.has(key) || plan.planVersionByPart.has(key)) return true;
  if (p.kind !== "tool_use") return false;
  if (p.tool === "AskUserQuestion") return parseAskInput(p.input) !== null;
  if (p.tool === "SendUserFile")
    return (
      results.get(p.id)?.isError !== true && parseSendUserFile(p.input) !== null
    );
  return false;
}
