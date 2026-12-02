import { parentPort } from "node:worker_threads";
import type {
  SemanticReport,
  SemanticWorkerRequest,
  SemanticWorkerResponse,
} from "@/common/shared-types";
import { computeLineMoves } from "../../../../../shared/lib/diff/diff-moves";

type SemJiff = typeof import("@plannotator/sem-jiff");
let engine: Promise<SemJiff> | null = null;
const loadEngine = () => (engine ??= import("@plannotator/sem-jiff"));

async function run(req: SemanticWorkerRequest): Promise<SemanticReport> {
  const { path, oldText, newText } = req;
  const started = performance.now();
  const lineMoves = computeLineMoves(oldText, newText);
  const sem = await loadEngine();
  const language = sem.languageForPath(path) ?? null;
  const base = {
    path,
    language,
    oldText,
    newText,
    lineMoves,
    oldLines: oldText.split("\n").length,
    newLines: newText.split("\n").length,
  };
  if (!language) {
    return {
      ...base,
      ms: Math.round(performance.now() - started),
      operations: [],
      folds: [],
      diagnostics: [],
      patch: "",
      summary: null,
    };
  }
  const result = await sem.semanticDiffFile(language, oldText, newText, path);
  const summary = sem.reviewSummary(result.semanticOperations);
  const indexOf = new Map(result.semanticOperations.map((op, i) => [op, i]));
  return {
    ...base,
    ms: Math.round(performance.now() - started),
    operations: result.semanticOperations,
    folds: result.semanticFolds,
    diagnostics: result.diagnostics,
    patch: result.patch,
    summary: {
      counts: summary.counts,
      lines: summary.lines,
      read: summary.read.map((op) => indexOf.get(op) ?? -1),
      skim: summary.skim.map((op) => indexOf.get(op) ?? -1),
    },
  };
}

parentPort?.on("message", async (req: SemanticWorkerRequest) => {
  let reply: SemanticWorkerResponse;
  try {
    reply = { id: req.id, ok: true, report: await run(req) };
  } catch (err) {
    reply = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    };
  }
  parentPort?.postMessage(reply);
});
