import { utilityProcess, type UtilityProcess } from "electron";
import semanticWorkerPath from "./semantic-worker?modulePath";
import { getFileView } from "@/main/fs/file-contents";
import type {
  SemanticReport,
  SemanticWorkerResponse,
} from "@/common/shared-types";

const SEMANTIC_TIMEOUT_MS = 30_000;
const CACHE_LIMIT = 200;

interface Waiter {
  resolve: (r: SemanticReport) => void;
  reject: (e: Error) => void;
}

interface Job {
  id: number;
  key: string;
  path: string;
  oldText: string;
  newText: string;
  waiters: Waiter[];
  worker?: UtilityProcess;
  timedOut?: boolean;
}

interface Cached {
  oldText: string;
  newText: string;
  report: SemanticReport;
}

let worker: UtilityProcess | null = null;
let seq = 0;
let running: Job | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const queue: Job[] = [];
const cache = new Map<string, Cached>();

function remember(job: Job, report: SemanticReport): void {
  cache.delete(job.key);
  cache.set(job.key, {
    oldText: job.oldText,
    newText: job.newText,
    report,
  });
  if (cache.size > CACHE_LIMIT) {
    cache.delete(cache.keys().next().value as string);
  }
}

function finish(job: Job, outcome: SemanticReport | Error): void {
  if (timer) clearTimeout(timer);
  timer = null;
  running = null;
  if (outcome instanceof Error) job.waiters.forEach((w) => w.reject(outcome));
  else {
    remember(job, outcome);
    job.waiters.forEach((w) => w.resolve(outcome));
  }
  pump();
}

// A separate process, not a worker thread: V8 aborts the whole process when a
// grammar's wasm runs it out of memory (tree-sitter-swift does).
function spawn(): UtilityProcess {
  const w = utilityProcess.fork(semanticWorkerPath, [], {
    serviceName: "Plan Semantic Diff",
  });
  w.on("message", (res: SemanticWorkerResponse) => {
    if (running?.worker !== w || res.id !== running.id) return;
    finish(running, res.ok ? res.report : new Error(res.error));
  });
  w.on("exit", (code) => {
    if (worker === w) worker = null;
    const job = running;
    if (job?.worker !== w) return;
    finish(
      job,
      job.timedOut
        ? new Error(
            `Stopped after ${SEMANTIC_TIMEOUT_MS / 1000} s without a result`,
          )
        : new Error(`semantic diff worker exited (${code})`),
    );
  });
  return w;
}

function pump(): void {
  if (running) return;
  const job = queue.shift();
  if (!job) return;
  running = job;
  worker ??= spawn();
  const w = worker;
  job.worker = w;
  timer = setTimeout(() => {
    job.timedOut = true;
    if (worker === w) worker = null;
    w.kill();
  }, SEMANTIC_TIMEOUT_MS);
  w.postMessage({
    id: job.id,
    path: job.path,
    oldText: job.oldText,
    newText: job.newText,
  });
}

const sameTexts = (
  a: { oldText: string; newText: string },
  b: { oldText: string; newText: string },
) => a.oldText === b.oldText && a.newText === b.newText;

/**
 * Same before/after texts as the diff tab, so line numbers line up with it.
 * One file is analysed at a time; `priority` jumps the queue for the file on screen.
 */
export async function getSemanticDiff(
  encoded: string,
  path: string,
  mode: "staged" | "unstaged",
  subPath: string,
  priority: boolean,
): Promise<SemanticReport> {
  const view = await getFileView(encoded, path, mode, subPath);
  if (view.binary) throw new Error("binary file");
  const texts = { oldText: view.oldText, newText: view.newText };
  const key = `${encoded}|${subPath}|${path}|${mode}`;

  const hit = cache.get(key);
  if (hit && sameTexts(hit, texts)) return hit.report;

  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    if (running?.key === key && sameTexts(running, texts)) {
      running.waiters.push(waiter);
      return;
    }
    const at = queue.findIndex((j) => j.key === key);
    const job: Job =
      at >= 0
        ? queue.splice(at, 1)[0]
        : { id: ++seq, key, path, ...texts, waiters: [] };
    Object.assign(job, texts);
    job.waiters.push(waiter);
    if (priority) queue.unshift(job);
    else if (at >= 0) queue.splice(at, 0, job);
    else queue.push(job);
    pump();
  });
}
