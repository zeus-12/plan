export interface AskQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[];
}

// Defensive parse — returns null if the input isn't the expected shape.
export function parseAskInput(input: unknown): AskQuestion[] | null {
  if (input == null || typeof input !== "object") return null;
  const questions = (input as { questions?: unknown }).questions;
  if (!Array.isArray(questions) || questions.length === 0) return null;
  const out: AskQuestion[] = [];
  for (const q of questions) {
    if (q == null || typeof q !== "object") return null;
    const obj = q as Record<string, unknown>;
    if (typeof obj.question !== "string" || !Array.isArray(obj.options))
      return null;
    const options: AskQuestion["options"] = [];
    for (const o of obj.options) {
      if (o == null || typeof o !== "object") return null;
      const opt = o as Record<string, unknown>;
      if (typeof opt.label !== "string") return null;
      options.push({
        label: opt.label,
        description:
          typeof opt.description === "string" ? opt.description : undefined,
      });
    }
    if (options.length === 0) return null;
    out.push({
      question: obj.question,
      header: typeof obj.header === "string" ? obj.header : undefined,
      multiSelect: obj.multiSelect === true,
      options,
    });
  }
  return out;
}

export interface Resolution {
  // Indices of the options that were chosen (exact-label match).
  selected: Set<number>;
  // Free-text the user typed via "Other" (no option matched), else null.
  custom: string | null;
  // False when we couldn't locate this question's answer in the result.
  parsed: boolean;
}

// The result serializes each answer as `"<question>"="<answer>"`; null when
// the marker is missing, and the caller shows the raw result instead.
function extractAnswer(question: string, resultText: string): string | null {
  const marker = `"${question}"="`;
  const start = resultText.indexOf(marker);
  if (start === -1) return null;
  const from = start + marker.length;
  const end = resultText.indexOf('"', from);
  if (end === -1) return null;
  return resultText.slice(from, end);
}

// Exact label equality is the verification; anything else is "Other" text,
// surfaced as `custom` (a label containing ", " degrades to that too).
function resolveSelection(q: AskQuestion, answer: string | null): Resolution {
  if (answer === null)
    return { selected: new Set(), custom: null, parsed: false };
  if (q.multiSelect) {
    const tokens = answer.split(", ").filter((t) => t.length > 0);
    const selected = new Set<number>();
    const matched = new Set<string>();
    q.options.forEach((o, i) => {
      if (tokens.includes(o.label)) {
        selected.add(i);
        matched.add(o.label);
      }
    });
    const extra = tokens.filter((t) => !matched.has(t));
    return {
      selected,
      custom: extra.length ? extra.join(", ") : null,
      parsed: true,
    };
  }
  const idx = q.options.findIndex((o) => o.label === answer);
  if (idx >= 0) return { selected: new Set([idx]), custom: null, parsed: true };
  return { selected: new Set(), custom: answer, parsed: true };
}

export function resolveAnswers(
  questions: AskQuestion[],
  resultText: string,
): Resolution[] {
  return questions.map((q) =>
    resolveSelection(q, extractAnswer(q.question, resultText)),
  );
}
