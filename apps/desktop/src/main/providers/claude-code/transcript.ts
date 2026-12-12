import { createHash } from "crypto";
import { createReadStream } from "fs";
import { readFile, open, stat } from "fs/promises";
import { createInterface } from "readline";
import { StringDecoder } from "string_decoder";
import { INLINE_RESULT_TOOLS, isImageResult } from "@/common/tool-result";
import {
  MIN_SNAPSHOT_BYTES,
  deleteSnapshots,
  loadSnapshot,
  saveSnapshot,
} from "./transcript-cache";
import type {
  Compaction,
  MessagePart,
  ConversationMessage,
  ParsedSession,
  SessionDelta,
  SessionDeltaClient,
} from "@/common/shared-types";

export type { MessagePart, ConversationMessage, ParsedSession };

type Json = unknown;

interface RawLine {
  type?: string;
  [k: string]: Json;
}

function asString(v: unknown): string {
  if (typeof v === "string") return v;
  if (v == null) return "";
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function parseAssistantParts(content: unknown): MessagePart[] {
  if (!Array.isArray(content)) return [];
  const parts: MessagePart[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    switch (c.type) {
      case "text":
        if (typeof c.text === "string" && c.text.length > 0) {
          parts.push({ kind: "text", text: c.text });
        }
        break;
      case "thinking":
        if (typeof c.thinking === "string" && c.thinking.length > 0) {
          parts.push({ kind: "thinking", text: c.thinking });
        }
        break;
      case "tool_use":
        parts.push({
          kind: "tool_use",
          id: typeof c.id === "string" ? c.id : "",
          tool: typeof c.name === "string" ? c.name : "?",
          input: c.input ?? null,
        });
        break;
    }
  }
  return parts;
}

type ToolResultPart = Extract<MessagePart, { kind: "tool_result" }>;

// `hash` is off for the session-list path, whose parts are counted and dropped.
function outputDigest(output: string): string {
  return createHash("sha1").update(output).digest("base64");
}

function toolResultPart(
  toolUseId: string,
  output: string,
  isError: boolean,
  hash: boolean,
): ToolResultPart {
  return {
    kind: "tool_result",
    toolUseId,
    output,
    isError,
    digest: hash ? outputDigest(output) : "",
    ...(isImageResult(output) ? { images: true } : {}),
  };
}

function parseUserParts(content: unknown, hash: boolean): MessagePart[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ kind: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts: MessagePart[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      if (item.length > 0) parts.push({ kind: "text", text: item });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    switch (c.type) {
      case "text":
        if (typeof c.text === "string" && c.text.length > 0) {
          parts.push({ kind: "text", text: c.text });
        }
        break;
      case "tool_result": {
        const toolUseId =
          typeof c.tool_use_id === "string" ? c.tool_use_id : "";
        parts.push(
          toolResultPart(
            toolUseId,
            asString(c.content),
            c.is_error === true,
            hash,
          ),
        );
        break;
      }
    }
  }
  return parts;
}

/** Session-level fields folded line by line. First sessionId/cwd/startedAt win;
 *  gitBranch/title/updatedAt track the latest line that carries them. */
interface MetaFields {
  sessionId: string;
  cwd: string | null;
  gitBranch: string | null;
  title: string | null;
  startedAt: string | null;
  updatedAt: string | null;
}

function freshMetaFields(): MetaFields {
  return {
    sessionId: "",
    cwd: null,
    gitBranch: null,
    title: null,
    startedAt: null,
    updatedAt: null,
  };
}

function applyMetaFields(fields: MetaFields, obj: RawLine): void {
  if (typeof obj.sessionId === "string" && !fields.sessionId)
    fields.sessionId = obj.sessionId;
  if (typeof obj.cwd === "string" && !fields.cwd) fields.cwd = obj.cwd;
  if (typeof obj.gitBranch === "string") fields.gitBranch = obj.gitBranch;
  if (obj.type === "ai-title" && typeof obj.aiTitle === "string")
    fields.title = obj.aiTitle;
  if (typeof obj.timestamp === "string") {
    if (!fields.startedAt) fields.startedAt = obj.timestamp;
    fields.updatedAt = obj.timestamp;
  }
}

// What the human types while Claude is mid-turn is recorded only as this
// attachment; no `user` line ever carries it.
function midTurnHumanPrompt(obj: RawLine): unknown {
  if (obj.type !== "attachment") return undefined;
  const a = obj.attachment as
    | { type?: unknown; origin?: { kind?: unknown }; prompt?: unknown }
    | undefined;
  return a?.type === "queued_command" && a.origin?.kind === "human"
    ? a.prompt
    : undefined;
}

/** Parse one message line's renderable parts, or null for non-message /
 *  no-renderable-parts lines (which don't count toward the transcript). */
function parseMessageLine(
  obj: RawLine,
  parentMessageUuid: string | null,
  hash = true,
): ConversationMessage | null {
  const midTurnPrompt = midTurnHumanPrompt(obj);
  if (
    obj.type !== "user" &&
    obj.type !== "assistant" &&
    midTurnPrompt === undefined
  )
    return null;
  const role = obj.type === "assistant" ? "assistant" : "user";
  const message = (
    obj as { message?: { content?: unknown; stop_reason?: unknown } }
  ).message;
  const content = midTurnPrompt ?? message?.content;
  const parts =
    role === "assistant"
      ? parseAssistantParts(content)
      : parseUserParts(content, hash);
  if (parts.length === 0) return null;

  const promptSource =
    obj.promptSource === "system" ||
    obj.promptSource === "typed" ||
    obj.promptSource === "queued"
      ? obj.promptSource
      : undefined;
  // A failed request is still written as an assistant turn; `isApiErrorMessage`
  // is what distinguishes it from a real reply. Carry Claude's own `error` /
  // `apiErrorStatus` through so consumers classify from these fields instead of
  // pattern-matching the printed text.
  const apiError =
    obj.isApiErrorMessage === true
      ? {
          kind: typeof obj.error === "string" ? obj.error : "unknown",
          ...(typeof obj.apiErrorStatus === "number"
            ? { status: obj.apiErrorStatus }
            : {}),
        }
      : undefined;
  return {
    uuid: typeof obj.uuid === "string" ? obj.uuid : "",
    parentUuid: typeof obj.parentUuid === "string" ? obj.parentUuid : null,
    parentMessageUuid,
    role,
    timestamp: typeof obj.timestamp === "string" ? obj.timestamp : "",
    parts,
    ...(obj.isMeta === true ? { isMeta: true } : {}),
    ...(promptSource ? { promptSource } : {}),
    ...(apiError ? { apiError } : {}),
    ...(obj.type === "assistant" && typeof message?.stop_reason === "string"
      ? { stopReason: message.stop_reason }
      : {}),
  };
}

/** Full transcript fold: meta fields plus every parsed message, in file order.
 *  Feeding it lines one at a time yields exactly what parsing the whole file at
 *  once yields — the property the incremental transcript reader relies on. */
interface SessionFold {
  fields: MetaFields;
  messages: ConversationMessage[];
  /** Every uuid'd line → the nearest message at or above it, which is what
   *  resolves `parentMessageUuid`. Non-message lines (`attachment`, and message
   *  lines with nothing renderable) pass their own owner down, so a chain like
   *  prompt → attachment → attachment → reply collapses to prompt → reply.
   *  Ancestors always precede their children in the file, so this folds
   *  append-only like everything else here. */
  owner: Map<string, string>;
  tools: Map<string, string>;
  // Every result per call id: a resumed or replayed call can repeat an id.
  results: Map<string, ToolResultPart[]>;
  /** `compact_boundary` uuid → its metadata, for the summary line that names
   *  it as parent. */
  compactions: Map<string, Compaction>;
}

function freshSessionFold(): SessionFold {
  return {
    fields: freshMetaFields(),
    messages: [],
    owner: new Map(),
    tools: new Map(),
    results: new Map(),
    compactions: new Map(),
  };
}

function indexParts(fold: SessionFold, message: ConversationMessage): void {
  for (const p of message.parts) {
    if (p.kind === "tool_use") fold.tools.set(p.id, p.tool);
    else if (p.kind === "tool_result") {
      const list = fold.results.get(p.toolUseId);
      if (list) list.push(p);
      else fold.results.set(p.toolUseId, [p]);
    }
  }
}

const wired = new WeakMap<ConversationMessage, ConversationMessage>();

// What the renderer gets: tool output stays in main unless the row shows it
// inline; the rest is read on demand (readToolOutput).
function wireMessage(
  fold: SessionFold,
  m: ConversationMessage,
): ConversationMessage {
  const cached = wired.get(m);
  if (cached) return cached;
  let out = m;
  if (m.parts.some((p) => p.kind === "tool_result" && !inline(fold, p))) {
    out = {
      ...m,
      parts: m.parts.map((p) =>
        p.kind === "tool_result" && !inline(fold, p)
          ? { ...p, output: null }
          : p,
      ),
    };
  }
  wired.set(m, out);
  return out;
}

// A result whose call isn't in the fold travels whole: nothing says it's safe
// to leave behind.
function inline(fold: SessionFold, p: ToolResultPart): boolean {
  const tool = fold.tools.get(p.toolUseId);
  return tool === undefined || INLINE_RESULT_TOOLS.has(tool);
}

export function wireMessages(
  messages: ConversationMessage[],
): ConversationMessage[] {
  const fold = freshSessionFold();
  for (const m of messages) indexParts(fold, m);
  return messages.map((m) => wireMessage(fold, m));
}

function applySessionLine(fold: SessionFold, line: string): void {
  if (!line.trim()) return;
  let obj: RawLine;
  try {
    obj = JSON.parse(line) as RawLine;
  } catch {
    return;
  }
  applyMetaFields(fold.fields, obj);
  const uuid = typeof obj.uuid === "string" ? obj.uuid : "";
  const parentUuid = typeof obj.parentUuid === "string" ? obj.parentUuid : "";
  if (uuid && obj.type === "system" && obj.subtype === "compact_boundary")
    fold.compactions.set(uuid, compactionOf(obj.compactMetadata));
  const parentOwner = fold.owner.get(parentUuid) ?? null;
  const parsed = parseMessageLine(obj, parentOwner);
  const message =
    parsed && obj.isCompactSummary === true
      ? {
          ...parsed,
          compaction: fold.compactions.get(parentUuid) ?? compactionOf(null),
        }
      : parsed;
  if (uuid) {
    if (message) fold.owner.set(uuid, uuid);
    else if (parentOwner) fold.owner.set(uuid, parentOwner);
  }
  if (message) {
    fold.messages.push(message);
    indexParts(fold, message);
  }
}

function compactionOf(meta: unknown): Compaction {
  const m = (meta ?? {}) as { trigger?: unknown; preTokens?: unknown };
  return {
    trigger: m.trigger === "auto" || m.trigger === "manual" ? m.trigger : null,
    preTokens: typeof m.preTokens === "number" ? m.preTokens : null,
  };
}

function packageSession(fold: SessionFold, filePath: string): ParsedSession {
  return {
    meta: {
      ...fold.fields,
      filePath,
      messageCount: fold.messages.length,
    },
    messages: fold.messages,
  };
}

export function parseSessionJsonl(
  raw: string,
  filePath: string,
): ParsedSession {
  const fold = freshSessionFold();
  for (const line of raw.split("\n")) applySessionLine(fold, line);
  return packageSession(fold, filePath);
}

export async function readSessionFile(
  filePath: string,
): Promise<ParsedSession> {
  const raw = await readFile(filePath, "utf-8");
  return parseSessionJsonl(raw, filePath);
}

// ── Incremental follow (append-only fast path) ──────────────────────────────
// The file of an actively-streaming session changes mtime on every write, so a
// naive "re-parse on mtime change" re-reads and fully re-parses the whole
// growing transcript several times a second (this froze the renderer once via
// the session list, and again via open chat tabs). JSONL is append-only in
// steady state, so instead we keep a per-file byte cursor and parse only what
// was appended since last time.
//
// "Steady state" carries two documented exceptions, both of which REWRITE
// bytes we already consumed: a streaming tool_use line is truncated and
// rewritten once its full input is assembled (see mergeSession's sameInput
// note), and a resumed session can rewrite the whole file. A shrink check
// alone misses the rewrite that ends up LARGER, so the follower re-reads the
// last consumed bytes each time and compares: any mismatch restarts the follow
// from byte 0. Correctness never depends on append-only holding — a rewrite
// just costs one full re-parse.

/** How many trailing consumed bytes are kept and re-verified per read. Tail
 *  rewrites replace the last line, so the window only needs to cover it. */
const TAIL_BYTES = 4096;

interface JsonlFollow {
  /** Bytes consumed so far — where the next incremental read starts. */
  bytesSeen: number;
  /** Decoder carries any incomplete trailing UTF-8 bytes across reads. */
  decoder: StringDecoder;
  /** The trailing partial line (no newline yet) carried to the next read. */
  leftover: string;
  /** The last ≤TAIL_BYTES raw bytes ending at `bytesSeen`, compared against
   *  the file on the next read to detect rewrites of consumed bytes. */
  tail: Buffer;
}

function freshFollow(): JsonlFollow {
  return {
    bytesSeen: 0,
    decoder: new StringDecoder("utf8"),
    leftover: "",
    tail: Buffer.alloc(0),
  };
}

/** `fh.read` may return short for a regular file in theory; loop to be exact.
 *  Returns false if the file ended before `len` bytes (treated as a rewrite). */
async function readExact(
  fh: Awaited<ReturnType<typeof open>>,
  buf: Buffer,
  len: number,
  position: number,
): Promise<boolean> {
  let done = 0;
  while (done < len) {
    const { bytesRead } = await fh.read(buf, done, len - done, position + done);
    if (bytesRead <= 0) return false;
    done += bytesRead;
  }
  return true;
}

/**
 * The complete lines appended to `filePath` since the last call with this
 * state. `reset: true` means previously-consumed bytes changed (the file was
 * rewritten or truncated): the follow restarted from byte 0 and `lines` covers
 * the whole file, so the caller must rebuild its fold state before applying.
 */
async function followJsonl(
  filePath: string,
  follow: JsonlFollow,
): Promise<{ lines: string[]; reset: boolean }> {
  const { size } = await stat(filePath);
  const fh = await open(filePath, "r");
  try {
    let reset = false;
    if (size < follow.bytesSeen) {
      reset = true;
    } else if (follow.tail.length > 0) {
      const win = Buffer.allocUnsafe(follow.tail.length);
      const ok = await readExact(
        fh,
        win,
        win.length,
        follow.bytesSeen - follow.tail.length,
      );
      if (!ok || !win.equals(follow.tail)) reset = true;
    }
    if (reset) Object.assign(follow, freshFollow());
    if (size === follow.bytesSeen) return { lines: [], reset };

    const len = size - follow.bytesSeen;
    const buf = Buffer.allocUnsafe(len);
    if (!(await readExact(fh, buf, len, follow.bytesSeen))) {
      // File shrank under us mid-read. Restart cleanly next call — and throw
      // rather than surface a partial fold (callers treat errors as "keep
      // whatever you showed before", which is truthful; an empty fold isn't).
      Object.assign(follow, freshFollow());
      throw new Error(`file changed mid-read: ${filePath}`);
    }
    // Copy (not subarray) so the tail doesn't pin a multi-MB read buffer.
    const joined = follow.tail.length ? Buffer.concat([follow.tail, buf]) : buf;
    follow.tail = Buffer.from(
      joined.subarray(Math.max(0, joined.length - TAIL_BYTES)),
    );
    follow.bytesSeen = size;
    const chunk = follow.leftover + follow.decoder.write(buf);
    const lines = chunk.split("\n");
    // The last element is either "" (file ended on a newline) or a partial
    // line still being written — carry it forward, unparsed, until complete.
    follow.leftover = lines.pop() ?? "";
    return { lines, reset };
  } finally {
    await fh.close();
  }
}

// ── Incremental session metadata ────────────────────────────────────────────

export interface SessionMetaLite extends MetaFields {
  messageCount: number;
}

interface MetaState {
  follow: JsonlFollow;
  fields: MetaFields;
  messageCount: number;
}

const metaStates = new Map<string, MetaState>();

function applyMetaLine(state: MetaState, line: string): void {
  if (!line.trim()) return;
  let obj: RawLine;
  try {
    obj = JSON.parse(line) as RawLine;
  } catch {
    return;
  }
  applyMetaFields(state.fields, obj);
  // Mirror parseSessionJsonl: a message with no renderable parts doesn't count.
  // Parsed and dropped (rather than kept like the transcript fold) so the meta
  // path never retains message bodies for every session in every project — and
  // for the same reason it doesn't resolve the message tree.
  if (parseMessageLine(obj, null, false)) state.messageCount += 1;
}

// Dedup concurrent reads of the same file so overlapping listSessions calls
// can't interleave and corrupt a file's running state (bytesSeen / leftover).
const metaInflight = new Map<string, Promise<SessionMetaLite>>();

/**
 * Title / messageCount / updatedAt for a session file, parsing only the bytes
 * appended since the last call (full re-fold when the follower detects a
 * rewrite). Cheap enough to call on every watcher tick.
 */
export function readSessionMeta(filePath: string): Promise<SessionMetaLite> {
  const existing = metaInflight.get(filePath);
  if (existing) return existing;
  const p = readSessionMetaInner(filePath).finally(() =>
    metaInflight.delete(filePath),
  );
  metaInflight.set(filePath, p);
  return p;
}

async function readSessionMetaInner(
  filePath: string,
): Promise<SessionMetaLite> {
  let state = metaStates.get(filePath);
  if (!state) {
    state = {
      follow: freshFollow(),
      fields: freshMetaFields(),
      messageCount: 0,
    };
    metaStates.set(filePath, state);
  }
  const { lines, reset } = await followJsonl(filePath, state.follow);
  if (reset) {
    state.fields = freshMetaFields();
    state.messageCount = 0;
  }
  for (const line of lines) applyMetaLine(state, line);
  return { ...state.fields, messageCount: state.messageCount };
}

// ── Incremental transcript (open chat tabs) ─────────────────────────────────
// Same follower, but the fold keeps the parsed messages so the renderer can be
// answered with just the messages past its cursor instead of a full re-read +
// full re-parse + multi-MB IPC payload on every watcher tick of a streaming
// session.

interface TranscriptState {
  follow: JsonlFollow;
  fold: SessionFold;
  /** Identity of this fold instance. Bumped whenever the fold restarts (first
   *  read, rewrite reset), invalidating every client cursor issued against the
   *  previous fold. */
  gen: number;
}

let nextGen = 1;

/** LRU by re-insertion. A fold retains the whole parsed transcript, so the
 *  count is bounded; eviction only costs the next reader a full re-parse. */
const MAX_FOLLOWED_TRANSCRIPTS = 8;
const transcriptStates = new Map<string, TranscriptState>();

const transcriptInflight = new Map<string, Promise<TranscriptState>>();
const droppedInflight = new Set<string>();

function advanceTranscript(filePath: string): Promise<TranscriptState> {
  const existing = transcriptInflight.get(filePath);
  if (existing) return existing;
  const p = advanceTranscriptInner(filePath).finally(() => {
    transcriptInflight.delete(filePath);
    droppedInflight.delete(filePath);
  });
  transcriptInflight.set(filePath, p);
  return p;
}

async function restoreTranscript(
  filePath: string,
): Promise<TranscriptState | null> {
  const snap = await loadSnapshot(filePath);
  if (!snap) return null;
  snapshotBytes.set(filePath, snap.bytesSeen);
  return {
    follow: {
      bytesSeen: snap.bytesSeen,
      decoder: new StringDecoder("utf8"),
      leftover: "",
      tail: Buffer.from(snap.tail),
    },
    fold: restoredFold(
      snap.fields,
      snap.messages,
      snap.owner,
      snap.compactions,
    ),
    gen: nextGen++,
  };
}

function restoredFold(
  fields: MetaFields,
  messages: ConversationMessage[],
  owner: Map<string, string>,
  compactions: Map<string, Compaction>,
): SessionFold {
  const fold: SessionFold = {
    ...freshSessionFold(),
    fields,
    messages,
    owner,
    compactions,
  };
  for (const m of messages) indexParts(fold, m);
  return fold;
}

// A snapshot rewrites the whole fold (tens of MB for a long chat), so a
// streaming turn saves when it goes quiet, or once per max-wait if it never does.
const SNAPSHOT_IDLE_MS = 5_000;
const SNAPSHOT_MAX_WAIT_MS = 60_000;
const snapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();
const snapshotBurstStart = new Map<string, number>();
const snapshotBytes = new Map<string, number>();

function scheduleSnapshot(filePath: string): void {
  const now = Date.now();
  const burstStart = snapshotBurstStart.get(filePath) ?? now;
  snapshotBurstStart.set(filePath, burstStart);
  clearTimeout(snapshotTimers.get(filePath));
  snapshotTimers.set(
    filePath,
    setTimeout(
      () => {
        snapshotTimers.delete(filePath);
        snapshotBurstStart.delete(filePath);
        const state = transcriptStates.get(filePath);
        if (!state) return;
        // Mid-advance the cursor is ahead of the fold (bytes read, lines not yet
        // applied); a snapshot then would drop those lines for good.
        if (transcriptInflight.has(filePath)) {
          scheduleSnapshot(filePath);
          return;
        }
        const { follow, fold } = state;
        // A partial trailing line would need the decoder's state, which can't be
        // saved; the next advance that ends on a newline will snapshot instead.
        if (follow.leftover !== "") return;
        if (follow.bytesSeen < MIN_SNAPSHOT_BYTES) return;
        if (snapshotBytes.get(filePath) === follow.bytesSeen) return;
        snapshotBytes.set(filePath, follow.bytesSeen);
        void saveSnapshot({
          filePath,
          bytesSeen: follow.bytesSeen,
          tail: follow.tail,
          fields: fold.fields,
          messages: fold.messages,
          owner: fold.owner,
          compactions: fold.compactions,
        });
      },
      Math.min(SNAPSHOT_IDLE_MS, burstStart + SNAPSHOT_MAX_WAIT_MS - now),
    ),
  );
}

async function advanceTranscriptInner(
  filePath: string,
): Promise<TranscriptState> {
  let state = transcriptStates.get(filePath);
  if (!state) {
    state = (await restoreTranscript(filePath)) ?? {
      follow: freshFollow(),
      fold: freshSessionFold(),
      gen: nextGen++,
    };
  }
  const { lines, reset } = await followJsonl(filePath, state.follow);
  if (reset) {
    state.fold = freshSessionFold();
    state.gen = nextGen++;
  }
  for (const line of lines) applySessionLine(state.fold, line);
  if (droppedInflight.has(filePath)) {
    forgetTranscript(filePath);
    return state;
  }
  transcriptStates.delete(filePath);
  transcriptStates.set(filePath, state);
  for (const key of transcriptStates.keys()) {
    if (transcriptStates.size <= MAX_FOLLOWED_TRANSCRIPTS) break;
    forgetTranscript(key);
  }
  if (state.follow.bytesSeen >= MIN_SNAPSHOT_BYTES) scheduleSnapshot(filePath);
  return state;
}

function forgetTranscript(filePath: string): void {
  transcriptStates.delete(filePath);
  clearTimeout(snapshotTimers.get(filePath));
  snapshotTimers.delete(filePath);
  snapshotBurstStart.delete(filePath);
  snapshotBytes.delete(filePath);
}

/** Drops matching transcripts' folds and caches; a read in flight still
 *  answers but keeps nothing, so no snapshot timer recreates the file. */
export async function dropTranscripts(
  match: (filePath: string) => boolean,
): Promise<void> {
  for (const key of [...transcriptStates.keys(), ...snapshotTimers.keys()])
    if (match(key)) forgetTranscript(key);
  for (const key of transcriptInflight.keys())
    if (match(key)) droppedInflight.add(key);
  await deleteSnapshots(match);
}

/**
 * Read a session transcript incrementally. Callers pass the `gen` and message
 * count from their previous read; when they match the live fold, the response
 * carries only the new messages. Any mismatch (first read, fold evicted, file
 * rewritten) falls back to a full restatement — the cursor can never produce a
 * transcript that differs from a from-scratch parse.
 */
export async function readSessionDelta(
  filePath: string,
  client?: SessionDeltaClient,
): Promise<SessionDelta> {
  const state = await advanceTranscript(filePath);
  const { messages } = state.fold;
  const meta = packageSession(state.fold, filePath).meta;
  const append =
    client !== undefined &&
    client.gen === state.gen &&
    client.have <= messages.length;
  return {
    gen: state.gen,
    mode: append ? "append" : "full",
    total: messages.length,
    meta,
    messages: (append ? messages.slice(client.have) : messages).map((m) =>
      wireMessage(state.fold, m),
    ),
  };
}

/** A tool result's output, or null when the transcript no longer holds that
 *  exact result (gone, or rewritten since the renderer got its digest). */
export async function readToolOutput(
  filePath: string,
  toolUseId: string,
  digest: string,
): Promise<string | null> {
  // Read-only: an output read must not rebuild an evicted fold or reorder the
  // folds the open chats rely on.
  const held = transcriptStates
    .get(filePath)
    ?.fold.results.get(toolUseId)
    ?.find((p) => p.digest === digest);
  if (held) return held.output;
  try {
    return await scanToolOutput(filePath, toolUseId, digest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function scanToolOutput(
  filePath: string,
  toolUseId: string,
  digest: string,
): Promise<string | null> {
  const lines = createInterface({
    input: createReadStream(filePath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  try {
    for await (const line of lines) {
      if (!line.includes(toolUseId)) continue;
      let obj: RawLine;
      try {
        obj = JSON.parse(line) as RawLine;
      } catch {
        continue;
      }
      if (obj.type !== "user") continue;
      for (const p of parseUserParts(
        (obj as { message?: { content?: unknown } }).message?.content,
        false,
      )) {
        if (p.kind !== "tool_result" || p.toolUseId !== toolUseId) continue;
        const output = p.output ?? "";
        if (outputDigest(output) === digest) return output;
      }
    }
  } finally {
    lines.close();
  }
  return null;
}
