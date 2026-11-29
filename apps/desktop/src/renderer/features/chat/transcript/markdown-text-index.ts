import workerUrl from "./markdown-text.worker.ts?worker&url";
import type {
  MarkdownTextReply,
  MarkdownTextRequest,
} from "./markdown-text.worker";

// The worker bundle's content hash is in its URL in a build, so a saved map
// can never outlive the parser that made it. A dev URL carries no hash.
const PERSIST_VERSION = import.meta.env.DEV ? null : workerUrl;
const MAX_HELD = 8;
const BATCH_CHARS = 64 * 1024;

export interface MarkdownTextIndex {
  get(source: string): string | undefined;
  // `wanted` is the chat's whole set; `settled` is false while a reply is
  // still streaming in, and the map is only saved once it settles.
  want(wanted: Set<string>, settled: boolean): void;
  // The parser threw on it, so it will never have text.
  failed(source: string): boolean;
  subscribe(listener: () => void): () => void;
  // Held while a transcript shows this chat: its queue is never evicted.
  retain(): () => void;
}

interface Entry {
  key: string;
  encoded: string;
  sessionId: string | null;
  texts: Map<string, string>;
  failed: Set<string>;
  wanted: Set<string>;
  queued: Set<string>;
  loaded: boolean;
  // Drop sequence the saved map was loaded at; null when it can't be saved.
  seq: number | null;
  settled: boolean;
  dirty: boolean;
  refs: number;
  listeners: Set<() => void>;
  api: MarkdownTextIndex;
}

const held = new Map<string, Entry>();

let worker: Worker | null = null;
let nextId = 1;
let inFlight: { id: number; entry: Entry; sources: string[] } | null = null;
const queue: { entry: Entry; source: string }[] = [];

function settle(job: NonNullable<typeof inFlight>, texts: (string | null)[]) {
  job.sources.forEach((s, i) => {
    job.entry.queued.delete(s);
    const text = texts[i];
    if (text === null || text === undefined) job.entry.failed.add(s);
    else job.entry.texts.set(s, text);
  });
  job.entry.dirty = true;
  notify(job.entry);
  maybeSave(job.entry);
}

// A worker that dies takes its batch with it: those sources are failed rather
// than retried, since one of them may be what killed it.
function workerFailed(err: unknown): void {
  console.error("markdown text worker failed:", err);
  worker?.terminate();
  worker = null;
  const job = inFlight;
  inFlight = null;
  if (job) settle(job, []);
  pump();
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(workerUrl, { type: "module" });
    worker.onmessage = (e: MessageEvent<MarkdownTextReply>) => {
      const job = inFlight;
      if (!job || job.id !== e.data.id) return;
      inFlight = null;
      settle(job, e.data.texts);
      pump();
    };
    worker.onerror = workerFailed;
    worker.onmessageerror = workerFailed;
  }
  return worker;
}

function pump(): void {
  if (inFlight) return;
  while (queue.length && !queue[0].entry.queued.has(queue[0].source)) {
    queue.shift();
  }
  if (!queue.length) return;
  const entry = queue[0].entry;
  const sources: string[] = [];
  let chars = 0;
  while (
    queue.length &&
    queue[0].entry === entry &&
    (sources.length === 0 || chars + queue[0].source.length <= BATCH_CHARS)
  ) {
    const { source } = queue.shift()!;
    if (!entry.queued.has(source)) continue;
    sources.push(source);
    chars += source.length;
  }
  if (!sources.length) return pump();
  inFlight = { id: nextId++, entry, sources };
  const req: MarkdownTextRequest = { id: inFlight.id, sources };
  getWorker().postMessage(req);
}

function notify(entry: Entry): void {
  for (const l of entry.listeners) l();
}

function enqueue(entry: Entry): void {
  if (!entry.loaded) return;
  for (const s of entry.wanted) {
    if (entry.texts.has(s) || entry.failed.has(s) || entry.queued.has(s))
      continue;
    entry.queued.add(s);
    queue.push({ entry, source: s });
  }
  pump();
}

function maybeSave(entry: Entry): void {
  if (entry.settled && entry.queued.size === 0) save(entry);
}

function save(entry: Entry): void {
  const { sessionId, seq } = entry;
  if (PERSIST_VERSION === null || sessionId === null || seq === null) return;
  if (!entry.dirty || !entry.loaded) return;
  entry.dirty = false;
  const entries: [string, string][] = [];
  for (const s of entry.wanted) {
    const t = entry.texts.get(s);
    if (t !== undefined) entries.push([s, t]);
  }
  void window.electronAPI
    .saveFindText(entry.encoded, sessionId, PERSIST_VERSION, seq, entries)
    .then((saved) => {
      if (saved) return;
      // The chat was archived or moved: this map must not come back.
      entry.seq = null;
      if (held.get(entry.key) === entry) held.delete(entry.key);
    })
    .catch(() => undefined);
}

function create(encoded: string, sessionId: string | null, key: string): Entry {
  const persisted = PERSIST_VERSION !== null && sessionId !== null;
  const entry: Entry = {
    key,
    encoded,
    sessionId,
    texts: new Map(),
    failed: new Set(),
    wanted: new Set(),
    queued: new Set(),
    loaded: !persisted,
    seq: null,
    settled: false,
    dirty: false,
    refs: 0,
    listeners: new Set(),
    api: {
      get: (s) => entry.texts.get(s),
      want: (wanted, settled) => {
        entry.wanted = wanted;
        entry.settled = settled;
        for (const s of entry.queued)
          if (!wanted.has(s)) entry.queued.delete(s);
        enqueue(entry);
        maybeSave(entry);
      },
      failed: (s) => entry.failed.has(s),
      subscribe: (l) => {
        entry.listeners.add(l);
        return () => entry.listeners.delete(l);
      },
      retain: () => {
        entry.refs++;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          if (--entry.refs === 0) save(entry);
        };
      },
    },
  };
  if (persisted) {
    void window.electronAPI
      .loadFindText(encoded, sessionId, PERSIST_VERSION)
      .then(
        ({ seq, entries }) => {
          entry.seq = seq;
          for (const [s, t] of entries ?? []) {
            if (!entry.texts.has(s)) entry.texts.set(s, t);
          }
        },
        () => undefined,
      )
      .then(() => {
        entry.loaded = true;
        notify(entry);
        enqueue(entry);
        maybeSave(entry);
      });
  }
  return entry;
}

if (PERSIST_VERSION !== null) {
  window.addEventListener("pagehide", () => {
    for (const e of held.values()) save(e);
  });
}

export function markdownTextIndex(
  encoded: string,
  sessionId: string | null,
): MarkdownTextIndex {
  const key = `${encoded}:${sessionId ?? ""}`;
  let entry = held.get(key);
  if (entry) {
    held.delete(key);
  } else {
    entry = create(encoded, sessionId, key);
  }
  held.set(key, entry);
  for (const [k, e] of held) {
    if (held.size <= MAX_HELD) break;
    if (e.refs > 0) continue;
    held.delete(k);
    e.queued.clear();
  }
  return entry.api;
}
