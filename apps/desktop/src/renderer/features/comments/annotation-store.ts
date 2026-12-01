import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { Annotation } from "@plan/shared/lib/comments/store";
import { generateMessage } from "@plan/shared/lib/comments/store";

/**
 * Where a comment was made, so the comment list can reopen it. Slice keys can't
 * be parsed back into a tab, so the surface records this when it adds the comment.
 */
export type CommentTarget =
  | { kind: "file"; path: string }
  | { kind: "diff"; subPath: string; path: string; staged: boolean }
  | { kind: "pr"; subPath: string; number: number; file?: string }
  | { kind: "chat"; sessionId: string };

/** An annotation as this store keeps it: the shared shape plus its origin. */
export interface StoredAnnotation extends Annotation {
  target?: CommentTarget;
}

export interface ChatSpan {
  messageUuid: string;
  partIndex: number;
  offset: number;
}

export interface ChatAnnotation {
  id: string;
  start: ChatSpan;
  end: ChatSpan;
  selectedText: string;
  comment: string;
}

export interface ChatAnchor {
  start: ChatSpan;
  end: ChatSpan;
}

export type NewAnnotation = Omit<StoredAnnotation, "id">;

export interface ProjectFileAnnotationInput {
  selectedText: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  comment: string;
}

export interface ProjectAnnotations {
  byFile: Record<string, StoredAnnotation[]>;
  /** Keyed by chat session id: a chat comment belongs to its chat alone, while
   *  every other slice is shared by the whole worktree. */
  chat: Record<string, ChatAnnotation[]>;
  byProjectFile: Record<string, StoredAnnotation[]>;
  pr: Record<string, StoredAnnotation[]>;
}

const EMPTY: ProjectAnnotations = {
  byFile: {},
  chat: {},
  byProjectFile: {},
  pr: {},
};

const NO_CHAT_ANNOTATIONS: ChatAnnotation[] = [];

const store = new Map<string, ProjectAnnotations>();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function storageKey(encoded: string): string {
  return `plan.annotations.${encoded}`;
}

export function reviveCommentTarget(raw: unknown): CommentTarget | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const t = raw as Record<string, unknown>;
  if (t.kind === "file" && typeof t.path === "string") {
    return { kind: "file", path: t.path };
  }
  if (
    t.kind === "diff" &&
    typeof t.subPath === "string" &&
    typeof t.path === "string" &&
    typeof t.staged === "boolean"
  ) {
    return {
      kind: "diff",
      subPath: t.subPath,
      path: t.path,
      staged: t.staged,
    };
  }
  if (
    t.kind === "pr" &&
    typeof t.subPath === "string" &&
    typeof t.number === "number"
  ) {
    return {
      kind: "pr",
      subPath: t.subPath,
      number: t.number,
      file: typeof t.file === "string" ? t.file : undefined,
    };
  }
  if (t.kind === "chat" && typeof t.sessionId === "string") {
    return { kind: "chat", sessionId: t.sessionId };
  }
  return undefined;
}

export function reviveAnnotation(raw: unknown): StoredAnnotation | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  if (
    typeof a.id !== "string" ||
    typeof a.selectedText !== "string" ||
    typeof a.startOffset !== "number" ||
    typeof a.endOffset !== "number" ||
    typeof a.comment !== "string" ||
    (a.side !== "left" && a.side !== "right")
  ) {
    return null;
  }
  const annotation: StoredAnnotation = {
    id: a.id,
    selectedText: a.selectedText,
    startOffset: a.startOffset,
    endOffset: a.endOffset,
    comment: a.comment,
    side: a.side,
    target: reviveCommentTarget(a.target),
  };
  if (a.context && typeof a.context === "object") {
    const c = a.context as Record<string, unknown>;
    annotation.context = {
      filePath: typeof c.filePath === "string" ? c.filePath : undefined,
      startLine: typeof c.startLine === "number" ? c.startLine : undefined,
      endLine: typeof c.endLine === "number" ? c.endLine : undefined,
    };
  }
  return annotation;
}

/** `fallbackUuid` covers an older shape that stored the message once at the top
 *  level instead of on each endpoint. */
function reviveChatSpan(raw: unknown, fallbackUuid: string): ChatSpan | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.partIndex !== "number" || typeof s.offset !== "number") {
    return null;
  }
  const messageUuid =
    typeof s.messageUuid === "string" ? s.messageUuid : fallbackUuid;
  if (!messageUuid) return null;
  return { messageUuid, partIndex: s.partIndex, offset: s.offset };
}

export function reviveChatAnnotation(raw: unknown): ChatAnnotation | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  if (
    typeof a.id !== "string" ||
    typeof a.selectedText !== "string" ||
    typeof a.comment !== "string"
  ) {
    return null;
  }
  const topUuid = typeof a.messageUuid === "string" ? a.messageUuid : "";

  const start = reviveChatSpan(a.start, topUuid);
  const end = reviveChatSpan(a.end, topUuid);
  if (start && end) {
    return {
      id: a.id,
      start,
      end,
      selectedText: a.selectedText,
      comment: a.comment,
    };
  }
  if (
    topUuid &&
    typeof a.partIndex === "number" &&
    typeof a.startOffset === "number" &&
    typeof a.endOffset === "number"
  ) {
    return {
      id: a.id,
      start: {
        messageUuid: topUuid,
        partIndex: a.partIndex,
        offset: a.startOffset,
      },
      end: {
        messageUuid: topUuid,
        partIndex: a.partIndex,
        offset: a.endOffset,
      },
      selectedText: a.selectedText,
      comment: a.comment,
    };
  }
  return null;
}

function reviveByPath(raw: unknown): Record<string, StoredAnnotation[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, StoredAnnotation[]> = {};
  for (const [path, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const revived = list
      .map(reviveAnnotation)
      .filter((a): a is StoredAnnotation => a !== null);
    if (revived.length > 0) out[path] = revived;
  }
  return out;
}

function reviveChatList(raw: unknown): ChatAnnotation[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(reviveChatAnnotation)
    .filter((a): a is ChatAnnotation => a !== null);
}

/**
 * Chat comments keyed by session. Older builds stored one flat list with the
 * session on each comment's `target`; those regroup under it, and comments that
 * never recorded a session are dropped since no chat can claim them.
 */
export function reviveChatBySession(
  raw: unknown,
): Record<string, ChatAnnotation[]> {
  const out: Record<string, ChatAnnotation[]> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const target = reviveCommentTarget(
        item && typeof item === "object"
          ? (item as Record<string, unknown>).target
          : undefined,
      );
      const annotation = reviveChatAnnotation(item);
      if (target?.kind !== "chat" || !annotation) continue;
      (out[target.sessionId] ??= []).push(annotation);
    }
    return out;
  }
  if (!raw || typeof raw !== "object") return out;
  for (const [sessionId, list] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    const revived = reviveChatList(list);
    if (revived.length > 0) out[sessionId] = revived;
  }
  return out;
}

export function parseProjectAnnotations(raw: string): ProjectAnnotations {
  const parsed = JSON.parse(raw) as {
    byFile?: unknown;
    chat?: unknown;
    byProjectFile?: unknown;
    pr?: unknown;
  };
  return {
    byFile: reviveByPath(parsed.byFile),
    chat: reviveChatBySession(parsed.chat),
    byProjectFile: reviveByPath(parsed.byProjectFile),
    pr: reviveByPath(parsed.pr),
  };
}

function load(encoded: string): ProjectAnnotations {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = window.localStorage.getItem(storageKey(encoded));
    if (!raw) return EMPTY;
    return parseProjectAnnotations(raw);
  } catch {
    return EMPTY;
  }
}

function persist(encoded: string, state: ProjectAnnotations) {
  if (typeof window === "undefined") return;
  try {
    if (countAll(state) === 0) {
      window.localStorage.removeItem(storageKey(encoded));
      return;
    }
    window.localStorage.setItem(storageKey(encoded), JSON.stringify(state));
  } catch {
    return;
  }
}

function get(encoded: string): ProjectAnnotations {
  let state = store.get(encoded);
  if (!state) {
    state = load(encoded);
    store.set(encoded, state);
  }
  return state;
}

function set(encoded: string, next: ProjectAnnotations) {
  store.set(encoded, next);
  persist(encoded, next);
  emit();
}

type RecordSlice = "byFile" | "byProjectFile" | "pr";

/** Replace one key's list, dropping the key once its list is empty. */
function withList<T>(
  record: Record<string, T[]>,
  key: string,
  list: T[],
): Record<string, T[]> {
  const { [key]: _drop, ...rest } = record;
  return list.length > 0 ? { ...rest, [key]: list } : rest;
}

type ListEdit<T> = (list: T[]) => T[];

function editRecord(
  encoded: string,
  slice: RecordSlice,
  key: string,
  edit: ListEdit<StoredAnnotation>,
) {
  const cur = get(encoded);
  set(encoded, {
    ...cur,
    [slice]: withList(cur[slice], key, edit(cur[slice][key] ?? [])),
  });
}

function editChat(
  encoded: string,
  sessionId: string,
  edit: ListEdit<ChatAnnotation>,
) {
  const cur = get(encoded);
  set(encoded, {
    ...cur,
    chat: withList(cur.chat, sessionId, edit(cur.chat[sessionId] ?? [])),
  });
}

function setComment<T extends { id: string; comment: string }>(
  id: string,
  comment: string,
): ListEdit<T> {
  return (list) => list.map((a) => (a.id === id ? { ...a, comment } : a));
}

function without<T extends { id: string }>(id: string): ListEdit<T> {
  return (list) => list.filter((a) => a.id !== id);
}

function addToRecord(
  encoded: string,
  slice: RecordSlice,
  key: string,
  ann: NewAnnotation,
) {
  editRecord(encoded, slice, key, (list) => [
    ...list,
    { ...ann, id: crypto.randomUUID() },
  ]);
}

function updateInRecord(
  encoded: string,
  slice: RecordSlice,
  key: string,
  id: string,
  comment: string,
) {
  editRecord(encoded, slice, key, setComment(id, comment));
}

function removeFromRecord(
  encoded: string,
  slice: RecordSlice,
  key: string,
  id: string,
) {
  editRecord(encoded, slice, key, without(id));
}

function clearRecordKey(encoded: string, slice: RecordSlice, key: string) {
  const cur = get(encoded);
  if (!(key in cur[slice])) return;
  set(encoded, { ...cur, [slice]: withList(cur[slice], key, []) });
}

/** Everything one chat would send: the worktree-wide slices plus that chat's
 *  own comments. A null session sees only the shared slices. */
function scopeTo(
  state: ProjectAnnotations,
  sessionId: string | null,
): ProjectAnnotations {
  const own = sessionId ? state.chat[sessionId] : undefined;
  return { ...state, chat: sessionId && own ? { [sessionId]: own } : {} };
}

/** Offsets only order the outgoing message; the span's endpoints suffice. */
function chatToAnnotations(chat: ChatAnnotation[]): Annotation[] {
  return chat.map((c) => ({
    id: c.id,
    selectedText: c.selectedText,
    startOffset: c.start.offset,
    endOffset: c.end.offset,
    comment: c.comment,
    side: "right",
  }));
}

function composeMessage(state: ProjectAnnotations): string {
  const pr = Object.values(state.pr).flat();
  const projectFile = Object.values(state.byProjectFile).flat();
  const diff = Object.values(state.byFile).flat();
  const chat = chatToAnnotations(Object.values(state.chat).flat());

  const parts: string[] = [];
  if (pr.length > 0) {
    parts.push(
      "On the PR:\n\n" +
        generateMessage(pr, {
          intro: "",
          leftLabel: "the original",
          rightLabel: "the changes",
        }),
    );
  }
  if (projectFile.length > 0) {
    parts.push(
      "On the files:\n\n" + generateMessage(projectFile, { intro: "" }),
    );
  }
  if (diff.length > 0) {
    parts.push(
      "On the code changes:\n\n" +
        generateMessage(diff, {
          intro: "",
          leftLabel: "the original",
          rightLabel: "the changes",
        }),
    );
  }
  if (chat.length > 0) {
    parts.push(
      "On the conversation:\n\n" + generateMessage(chat, { intro: "" }),
    );
  }
  return parts.join("\n\n");
}

export interface CommentListItem {
  id: string;
  group: string;
  location: string | null;
  selectedText: string;
  comment: string;
  target?: CommentTarget;
  remove: () => void;
}

function locationOf(a: StoredAnnotation): string | null {
  const ctx = a.context;
  if (!ctx?.filePath) return null;
  if (ctx.startLine == null) return ctx.filePath;
  const lines =
    ctx.endLine != null && ctx.endLine !== ctx.startLine
      ? `L${ctx.startLine}-${ctx.endLine}`
      : `L${ctx.startLine}`;
  return `${ctx.filePath}:${lines}`;
}

/** Same order as {@link composeMessage}, so the chip reads the way Claude
 *  receives it. */
function commentList(
  encoded: string,
  state: ProjectAnnotations,
): CommentListItem[] {
  const out: CommentListItem[] = [];
  const fromRecord = (
    slice: RecordSlice,
    record: Record<string, StoredAnnotation[]>,
    group: string,
  ) => {
    for (const [key, list] of Object.entries(record)) {
      for (const a of list) {
        out.push({
          id: a.id,
          group,
          location: locationOf(a),
          selectedText: a.selectedText,
          comment: a.comment,
          target: a.target,
          remove: () => removeFromRecord(encoded, slice, key, a.id),
        });
      }
    }
  };
  fromRecord("pr", state.pr, "PR");
  fromRecord("byProjectFile", state.byProjectFile, "Files");
  fromRecord("byFile", state.byFile, "Code changes");
  for (const [sessionId, list] of Object.entries(state.chat)) {
    for (const c of list) {
      out.push({
        id: c.id,
        group: "Conversation",
        location: null,
        selectedText: c.selectedText,
        comment: c.comment,
        target: { kind: "chat", sessionId },
        remove: () => editChat(encoded, sessionId, without(c.id)),
      });
    }
  }
  return out;
}

function countAll(state: ProjectAnnotations): number {
  return (
    Object.values(state.byFile).flat().length +
    Object.values(state.chat).flat().length +
    Object.values(state.byProjectFile).flat().length +
    Object.values(state.pr).flat().length
  );
}

/** Pure views over a snapshot, exported for tests. */
export function scopedView(
  encoded: string,
  state: ProjectAnnotations,
  sessionId: string | null,
) {
  const scoped = scopeTo(state, sessionId);
  return {
    totalComments: countAll(scoped),
    composedMessage: composeMessage(scoped),
    comments: commentList(encoded, scoped),
  };
}

export function withoutScope(
  state: ProjectAnnotations,
  sessionId: string | null,
): ProjectAnnotations {
  return {
    ...EMPTY,
    chat: sessionId ? withList(state.chat, sessionId, []) : state.chat,
  };
}

export interface ProjectAnnotationsApi {
  annotationsByFile: Record<string, StoredAnnotation[]>;
  chatAnnotationsBySession: Record<string, ChatAnnotation[]>;
  annotationsByProjectFile: Record<string, StoredAnnotation[]>;
  annotationsByPr: Record<string, StoredAnnotation[]>;

  /** The figures below cover the shared slices plus the scoped chat's comments. */
  totalComments: number;
  composedMessage: string;
  comments: CommentListItem[];

  addFileAnnotation: (path: string, ann: NewAnnotation) => void;
  updateFileAnnotation: (path: string, id: string, comment: string) => void;
  removeFileAnnotation: (path: string, id: string) => void;
  /** The file's content changed, so stored offsets no longer match the screen. */
  clearFileAnnotations: (path: string) => void;

  addProjectFileAnnotation: (
    path: string,
    input: ProjectFileAnnotationInput,
  ) => void;
  updateProjectFileAnnotation: (
    path: string,
    id: string,
    comment: string,
  ) => void;
  removeProjectFileAnnotation: (path: string, id: string) => void;

  addPrAnnotation: (key: string, ann: NewAnnotation) => void;
  updatePrAnnotation: (key: string, id: string, comment: string) => void;
  removePrAnnotation: (key: string, id: string) => void;

  addChatAnnotation: (
    sessionId: string,
    anchor: ChatAnchor,
    selectedText: string,
    comment: string,
  ) => void;
  updateChatAnnotation: (
    sessionId: string,
    id: string,
    comment: string,
  ) => void;
  removeChatAnnotation: (sessionId: string, id: string) => void;

  /** Discard the comments in scope; other chats keep theirs. */
  clearScoped: () => void;
}

export function getChatAnnotations(
  bySession: Record<string, ChatAnnotation[]>,
  sessionId: string,
): ChatAnnotation[] {
  return bySession[sessionId] ?? NO_CHAT_ANNOTATIONS;
}

/** `chatSessionId` is the chat these comments would be sent to; its comments
 *  join the shared ones in the totals, message, list and clear. */
export function useProjectAnnotations(
  encoded: string,
  chatSessionId: string | null = null,
): ProjectAnnotationsApi {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => get(encoded),
    () => get(encoded),
  );

  const ops = useMemo(
    () => ({
      addFileAnnotation: (path: string, ann: NewAnnotation) =>
        addToRecord(encoded, "byFile", path, ann),
      updateFileAnnotation: (path: string, id: string, comment: string) =>
        updateInRecord(encoded, "byFile", path, id, comment),
      removeFileAnnotation: (path: string, id: string) =>
        removeFromRecord(encoded, "byFile", path, id),
      clearFileAnnotations: (path: string) =>
        clearRecordKey(encoded, "byFile", path),

      addProjectFileAnnotation: (
        path: string,
        input: ProjectFileAnnotationInput,
      ) =>
        addToRecord(encoded, "byProjectFile", path, {
          selectedText: input.selectedText,
          startOffset: input.startOffset,
          endOffset: input.endOffset,
          comment: input.comment,
          side: "right",
          context: {
            filePath: path,
            startLine: input.startLine,
            endLine: input.endLine,
          },
          target: { kind: "file", path },
        }),
      updateProjectFileAnnotation: (
        path: string,
        id: string,
        comment: string,
      ) => updateInRecord(encoded, "byProjectFile", path, id, comment),
      removeProjectFileAnnotation: (path: string, id: string) =>
        removeFromRecord(encoded, "byProjectFile", path, id),

      addPrAnnotation: (key: string, ann: NewAnnotation) =>
        addToRecord(encoded, "pr", key, ann),
      updatePrAnnotation: (key: string, id: string, comment: string) =>
        updateInRecord(encoded, "pr", key, id, comment),
      removePrAnnotation: (key: string, id: string) =>
        removeFromRecord(encoded, "pr", key, id),

      addChatAnnotation: (
        sessionId: string,
        anchor: ChatAnchor,
        selectedText: string,
        comment: string,
      ) =>
        editChat(encoded, sessionId, (list) => [
          ...list,
          {
            id: crypto.randomUUID(),
            start: anchor.start,
            end: anchor.end,
            selectedText,
            comment,
          },
        ]),
      updateChatAnnotation: (sessionId: string, id: string, comment: string) =>
        editChat(encoded, sessionId, setComment(id, comment)),
      removeChatAnnotation: (sessionId: string, id: string) =>
        editChat(encoded, sessionId, without(id)),
    }),
    [encoded],
  );

  const clearScoped = useCallback(
    () => set(encoded, withoutScope(get(encoded), chatSessionId)),
    [encoded, chatSessionId],
  );

  const { totalComments, composedMessage, comments } = useMemo(
    () => scopedView(encoded, snapshot, chatSessionId),
    [encoded, snapshot, chatSessionId],
  );

  return {
    annotationsByFile: snapshot.byFile,
    chatAnnotationsBySession: snapshot.chat,
    annotationsByProjectFile: snapshot.byProjectFile,
    annotationsByPr: snapshot.pr,
    totalComments,
    composedMessage,
    comments,
    clearScoped,
    ...ops,
  };
}
