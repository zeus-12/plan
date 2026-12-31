/** Types shared between main and renderer. No runtime imports allowed here. */

import type { TerminalInputState } from "./chat-engines";

export type MessagePart =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | {
      kind: "tool_use";
      id: string;
      tool: string;
      input: unknown;
    }
  | {
      kind: "tool_result";
      toolUseId: string;
      // Null when it didn't travel with the transcript: read it on demand by
      // `digest` (see session:toolOutput).
      output: string | null;
      isError?: boolean;
      digest: string;
      images?: boolean;
    };

export interface ConversationMessage {
  uuid: string;
  parentUuid: string | null;
  /** Nearest ancestor that is itself a rendered message. Claude threads
   *  `attachment` lines between a prompt and its reply, so a reply's
   *  `parentUuid` usually names a line the transcript never renders — walking
   *  `parentUuid` alone gives a disconnected forest, not a conversation tree. */
  parentMessageUuid: string | null;
  role: "user" | "assistant";
  timestamp: string;
  parts: MessagePart[];
  /** True for harness-injected turns (skill bodies, context caveats, loop
   *  instructions) — these are machinery, not something the user typed, so the
   *  UI renders them as a muted system card rather than a user bubble. */
  isMeta?: boolean;
  /** How the prompt was submitted: "typed" straight into the TUI, "queued"
   *  behind a turn that was already running, or "system" for harness-injected
   *  ones (loop tick, task-notification re-injection). Absent on assistant
   *  turns, on tool results, and on prompts Claude Code handles locally without
   *  a request (`/compact`) — so its presence is also what separates a real
   *  submission from the machinery sharing the `user` role. */
  promptSource?: "typed" | "system" | "queued";
  /** Present when this assistant turn is one Claude wrote for a failed request
   *  (`isApiErrorMessage`) rather than a real reply — its own classification of
   *  what went wrong. See api-errors for which of these are worth retrying. */
  apiError?: { kind: string; status?: number };
  /** The API's `stop_reason` for the response this assistant line belongs to.
   *  Anything but "tool_use" means the line is part of the turn's final reply. */
  stopReason?: string;
  /** Present only on the summary Claude Code writes when it compacts the
   *  context (`isCompactSummary`); the text parts are that summary. */
  compaction?: Compaction;
}

/** From the `compact_boundary` line the summary hangs off; null when that line
 *  is missing or doesn't carry the field. */
export interface Compaction {
  trigger: "auto" | "manual" | null;
  preTokens: number | null;
}

export interface SessionMeta {
  sessionId: string;
  filePath: string;
  cwd: string | null;
  gitBranch: string | null;
  title: string | null;
  startedAt: string | null;
  updatedAt: string | null;
  messageCount: number;
}

export interface ParsedSession {
  meta: SessionMeta;
  messages: ConversationMessage[];
}

/** Client cursor for incremental `session:read`: the `gen` and message count
 *  from the previous response. */
export interface SessionDeltaClient {
  gen: number;
  /** Messages the client already holds from this gen. */
  have: number;
}

/** Incremental `session:read` response. `gen` identifies main's fold instance —
 *  a cursor is only valid against the same gen. */
export interface SessionDelta {
  gen: number;
  /** "append": `messages` are the ones past the client's cursor — concatenate.
   *  "full": `messages` restate the whole transcript (no/stale client cursor). */
  mode: "full" | "append";
  /** Total messages in the fold — lets the client verify prev + append add up. */
  total: number;
  meta: SessionMeta;
  messages: ConversationMessage[];
}

export interface GitDiffResult {
  available: boolean;
  diff: string;
  error?: string;
}

export interface FileContents {
  oldText: string;
  newText: string;
  binary: boolean;
}

export interface FileView {
  oldText: string;
  newText: string;
  diffBody: string;
  binary: boolean;
}

/** Absolute filesystem paths to the before/after image files for an image diff. */
export interface FileImageDiff {
  oldPath: string | null;
  newPath: string | null;
}

/** Match options for the project-wide Search tab (mirrors VS Code's toggles). */
export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

/** One matching line within a file (a single line can hold several matches). */
export interface SearchMatch {
  /** 1-based line number. */
  line: number;
  /** The raw line text (for the result preview). */
  text: string;
  /** Char-offset ranges of every match within `text`. */
  ranges: { start: number; end: number }[];
}

export interface SearchFileResult {
  /** Project-relative POSIX path. */
  path: string;
  matches: SearchMatch[];
}

export interface SearchResult {
  files: SearchFileResult[];
  totalMatches: number;
  /** True when a cap (files scanned or matches collected) cut the results off. */
  truncated: boolean;
  /** Set when the query is an invalid regex; `files` is then empty. */
  error?: string;
}

export interface ProjectEntry {
  encoded: string;
  cwd: string;
  mtimeMs: number;
  archived: boolean;
}

/** A skill/command invocable as `/name` in the Claude Code TUI. */
export interface SkillInfo {
  /** Invocation name without the leading slash, e.g. "code-review". */
  name: string;
  /** Frontmatter description (may be empty). */
  description: string;
  /** Where it was discovered — drives the menu badge. */
  source: "project" | "personal" | "plugin";
}

/** A named group of chats inside one worktree's chat list. Never empty. */
export interface ChatFolder {
  id: string;
  name: string;
  collapsed: boolean;
  sessionIds: string[];
}

export interface SessionListEntry {
  sessionId: string;
  filePath: string;
  mtimeMs: number;
  archived: boolean;
  /** Display title: a user-assigned name if set, else the auto-derived title. */
  title: string | null;
  /**
   * The auto-derived title from the transcript, regardless of any user rename.
   * Lets search match the original name and the UI hint what a chat was called
   * before it was renamed. Equal to `title` when the chat hasn't been renamed.
   */
  derivedTitle: string | null;
  messageCount: number;
  updatedAt: number | string | null;
}

export type SessionEventKind =
  | "new-session"
  | "session-changed"
  | "project-added"
  // Emitted by worktree-watcher when the real repo on disk changes (file edit,
  // git stage/commit/checkout). Carries no sessionId — the renderer treats it
  // as "re-pull git + bump content revision for this project".
  | "worktree-changed";

export interface SessionEvent {
  kind: SessionEventKind;
  encoded: string;
  sessionId?: string;
  filePath?: string;
}

export interface GitFileStatus {
  path: string;
  staged: boolean;
  unstaged: boolean;
  code: string;
}

export interface GitStatusResult {
  available: boolean;
  branch: string | null;
  files: GitFileStatus[];
  /** Commits ahead of upstream (0 when none / no upstream). */
  ahead: number;
  /** Whether the branch has an upstream configured. */
  hasUpstream: boolean;
}

export interface GitOpResult {
  ok: boolean;
  error?: string;
}

/** One commit a push would send. */
export interface PendingCommit {
  sha: string;
  subject: string;
}

/** What pushing this repo would do, read from git before anything runs. */
export interface PushPreview {
  available: boolean;
  branch: string | null;
  /** Configured upstream ref (`origin/main`); null when unpublished. */
  upstream: string | null;
  /** Ref a first push would create; null when there's no `origin` remote. */
  publishTarget: string | null;
  /** Pending commits, newest first, capped — `truncated` marks the cap. */
  commits: PendingCommit[];
  truncated: boolean;
}

/** One commit's identity as reported by `git blame --porcelain`. */
export interface BlameCommit {
  hash: string;
  author: string;
  /** Author email without the surrounding <>. */
  authorMail: string;
  /** Author time in epoch milliseconds. */
  authorTime: number;
  /** Commit subject (first line of the message). */
  summary: string;
}

/** All-zero hash git blame assigns to lines not yet committed. */
export const UNCOMMITTED_BLAME_HASH = "0".repeat(40);

export interface BlameResult {
  /** Commit hash per file line; index = line number − 1. */
  lineHashes: string[];
  commits: Record<string, BlameCommit>;
  /** The repo's user.email — lets the UI label the user's own commits "You". */
  userEmail: string | null;
}

/**
 * The blame hover card's lazy fetch: just the full commit message — author,
 * date, and hash are already on the BlameCommit the blame pass returned.
 */
export interface CommitDetails {
  /** Full commit message: subject + body. */
  message: string;
  /**
   * The commit's page on the repo's hosting service, or null when the repo's
   * remote isn't on a host whose URL layout we know exactly (self-hosted,
   * enterprise, no remote) — the card then shows the hash unlinked.
   */
  url: string | null;
}

export interface DiscoveredRepo {
  /** Absolute repo root. */
  path: string;
  /** Path relative to the project cwd. "" for root-level repos. */
  subPath: string;
  /** Canonical git dir; equal across worktrees of the same source repo. */
  commonDir: string;
  branch: string | null;
}

/** One repo's checkout within a Plan-managed worktree. */
export interface WorktreeRepoRecord {
  subPath: string;
  /** Absolute path to this repo's worktree checkout (under ~/.plan/worktrees/…). */
  path: string;
  branch: string;
  base: string;
}

/** One repo checkout discovered from Git rather than Plan's own store. */
export interface ExternalWorktreeRepoRecord {
  /** External worktrees are opened as standalone repo roots. */
  subPath: "";
  path: string;
  /** Null when the checkout has a detached HEAD. */
  branch: string | null;
  head: string;
}

interface WorktreeRecordBase {
  id: string;
  /** Claude-encoded project cwd this worktree belongs to. */
  projectEncoded: string;
  name: string;
  /** Absolute root dir holding this worktree's repo checkouts. */
  rootPath: string;
  /**
   * Encoded key for the worktree's own cwd (rootPath). The workspace swaps to
   * this so all `(encoded, subPath)` content ops scope to the worktree.
   */
  encoded: string;
  /**
   * Newest session-transcript mtime under this worktree's own `encoded` cwd —
   * the same activity clock `ProjectEntry.mtimeMs` carries. Derived on read,
   * never persisted, so it can't go stale in `worktrees.json`.
   */
  mtimeMs: number;
}

/** A worktree Plan created and can safely mutate. */
export interface ManagedWorktreeRecord extends WorktreeRecordBase {
  kind: "managed";
  repos: WorktreeRepoRecord[];
  createdAt: number;
}

/** A checkout another Git client created; Plan only opens and inspects it. */
export interface ExternalWorktreeRecord extends WorktreeRecordBase {
  kind: "external";
  repos: ExternalWorktreeRepoRecord[];
}

export type WorktreeRecord = ManagedWorktreeRecord | ExternalWorktreeRecord;

/** Per-project defaults that pre-fill new worktrees + the Run/Build terminals. */
export interface ProjectDefaults {
  /** Base branch of the last worktree created here; pre-fills the next one. */
  base?: string;
  /**
   * Legacy branch-prefix for new worktrees. No longer surfaced in the UI; kept
   * in the type so existing `worktrees.json` data round-trips.
   */
  branchPrefix?: string;
  /**
   * Legacy per-repo setup map (subPath → command). Never executed — no longer
   * surfaced in the UI; kept in the type so existing `worktrees.json` data
   * round-trips.
   */
  setup?: Record<string, string>;
  /**
   * Legacy per-repo run map (subPath → dev-server command). Superseded by the
   * single project-level `runCommand` below; kept in the type so existing
   * `worktrees.json` data round-trips, but no longer surfaced in the UI.
   */
  run?: Record<string, string>;
  /**
   * Legacy single "Run" command. Superseded by `runCommands`; still read (and
   * migrated) so existing `worktrees.json` data keeps working, but no longer
   * written by the UI.
   */
  runCommand?: string;
  /** Legacy single build command (once prepended to the Run command). @see buildCommands */
  buildCommand?: string;
  /**
   * The "Run" terminal's command list — shared across all worktrees + sessions
   * of this project. Each entry runs in its own per-worktree pty
   * (`run:<encoded>:<entry.id>`) and gets its own sub-tab; "Run all" starts them
   * together. Absent = fall back to the legacy `runCommand`.
   */
  runCommands?: CommandEntry[];
  /**
   * The "Build" terminal's command list. Same shape as `runCommands`, surfaced
   * only inside a worktree (pty `build:<encoded>:<entry.id>`).
   */
  buildCommands?: CommandEntry[];
  /**
   * The "Scripts" terminal's list — one-off tasks you reach for occasionally
   * (pty `script:<encoded>:<entry.id>`), each carrying a `name` to be labelled
   * by. There's no "run all": a script is started deliberately, one at a time.
   * Absent or empty hides the Scripts terminal entirely.
   */
  scripts?: CommandEntry[];
}

/**
 * One command in a Run/Build/Scripts terminal's list. `subPath` targets a git
 * sub-repo of a multi-repo project (the command runs in that repo's dir); "" /
 * undefined runs it at the project root.
 */
export interface CommandEntry {
  /** Stable id — the pty key suffix + sub-tab key. Persisted so ptys survive reloads. */
  id: string;
  command: string;
  subPath?: string;
  /**
   * What to call this entry in its sub-tab. Scripts are named (that's how you
   * tell `deploy` from `seed db` at a glance); Run/Build entries have no name
   * and fall back to the command itself.
   */
  name?: string;
}

export interface CreateWorktreeInput {
  name: string;
  branch: string;
  /** Default base branch, used for any repo without an entry in `bases`. */
  base: string;
  /**
   * Per-repo base-branch overrides, keyed by repo subPath ("" = root repo).
   * Each value is a branch name resolved against that repo's remote — the
   * worktree forks from `<remote>/<base>`, never a possibly-stale local branch.
   * Lets a multi-repo worktree fork each repo from a branch that exists there.
   */
  bases?: Record<string, string>;
  /**
   * SubPaths of the repos this worktree should span. When omitted, every
   * discovered repo is included. Lets the user skip repos they won't touch (and
   * add them later via `addReposToWorktree`).
   */
  repos?: string[];
}

/** Add one or more not-yet-included repos to an existing worktree. */
export interface AddReposToWorktreeInput {
  /** subPath → base branch, for each repo to add to the worktree. */
  bases: Record<string, string>;
}

/** Fields the user approves in the Create PR modal before `gh pr create` runs. */
export interface CreatePrInput {
  title: string;
  body: string;
  base: string;
}

/** Outcome of opening a PR for one repo in a worktree. */
export interface CreatePrRepoResult {
  subPath: string;
  /** Human label for the repo ("repo root" or its subPath). */
  label: string;
  /** PR URL when created (or already open). */
  url?: string;
  /** True when the PR already existed and we returned its URL. */
  existed?: boolean;
  /** True when the repo had no commits ahead of base — intentionally not a PR. */
  skipped?: boolean;
  /** Failure reason for this repo (push or gh error). */
  error?: string;
}

export interface CreatePrResult {
  repos: CreatePrRepoResult[];
}

// ── GitHub PR viewer ─────────────────────────────────────────────────────────
// Read-only browsing of a repo's pull requests via the `gh` CLI. Shapes mirror
// what `gh pr list` / `gh pr view` / the REST API actually return (verified),
// normalized to the fields the UI needs.

export type PrState = "OPEN" | "CLOSED" | "MERGED";
/** Rolled-up CI state; null when the PR has no checks at all. */
export type PrChecks = "success" | "failure" | "pending" | null;

/** One PR row in the sidebar list — cheap to fetch (`gh pr list`). */
export interface PrSummary {
  number: number;
  title: string;
  state: PrState;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  author: string;
  authorIsBot: boolean;
  /** ISO timestamp of the last update (drives stale-while-revalidate). */
  updatedAt: string;
  checks: PrChecks;
  url: string;
}

export interface PrListResult {
  /** True when the repo has a GitHub remote and `gh` could list its PRs. */
  available: boolean;
  prs: PrSummary[];
  error?: string;
}

/** What produced a timeline entry: a conversation comment, a review, or an
 * inline (code-anchored) review comment. */
export type PrCommentKind = "comment" | "review" | "review-comment";

export interface PrComment {
  kind: PrCommentKind;
  id: string;
  author: string;
  /** Reliable: derived from the REST `user.type === "Bot"`. */
  authorIsBot: boolean;
  body: string;
  createdAt: string;
  url: string;
  /** review only: APPROVED / CHANGES_REQUESTED / COMMENTED / DISMISSED. */
  reviewState?: string;
  /** review-comment only: file + line the note is anchored to. */
  path?: string;
  line?: number | null;
  /** review-comment only: the code snippet GitHub attaches to the note. */
  diffHunk?: string;
  /** review-comment only: parent id for threaded replies (null = top of thread). */
  inReplyToId?: string | null;
}

export interface PrCommit {
  oid: string;
  messageHeadline: string;
  author: string;
  committedDate: string;
}

/**
 * The PR "shell": everything a single `gh pr view` returns — header fields, the
 * description body, and the commit list. Fast to fetch (no pagination, no diff,
 * no network ref-fetch), so it paints the header, description, and Commits tab
 * first while the heavier sections (conversation, diff, head ref) stream in
 * independently. See getPrMeta / getPrConversation / getPrDiff / getPrHeadSha —
 * the PR view fetches all four in parallel and renders each as it lands.
 */
export interface PrMeta {
  number: number;
  title: string;
  body: string;
  state: PrState;
  isDraft: boolean;
  url: string;
  author: string;
  authorIsBot: boolean;
  createdAt: string;
  mergedAt: string | null;
  baseRefName: string;
  headRefName: string;
  additions: number;
  deletions: number;
  commits: PrCommit[];
}

export interface PrMetaResult {
  ok: boolean;
  meta?: PrMeta;
  error?: string;
}

/** The PR conversation timeline (issue comments + reviews + inline review
 * comments, merged chronological). Its own call because the paginated REST
 * endpoints are the slowest part and shouldn't block the header. */
export interface PrConversationResult {
  ok: boolean;
  timeline?: PrComment[];
  error?: string;
}

/** The raw unified diff (`gh pr diff`); parse with parseUnifiedDiff in the UI.
 * Its own call because a large diff shouldn't block the conversation. */
export interface PrDiffResult {
  ok: boolean;
  diff?: string;
  error?: string;
}

/** The PR head commit SHA — the "new" side of every file diff. The "old" side is
 * reconstructed from the diff (reverse-applied to the head blob), so no base SHA
 * is needed. Its own call because it does a network `git fetch pull/N/head`,
 * which only the Files tab needs. `headSha` is null when the head ref couldn't
 * be fetched (offline / no access). */
export interface PrHeadShaResult {
  ok: boolean;
  headSha?: string | null;
  error?: string;
}

/** The PR head blob for one file (the "new" side). The "old" side is
 * reconstructed in the renderer by reverse-applying the diff. */
export interface PrFileView {
  text: string;
  binary: boolean;
}

/** A newer published release than the running app, per the GitHub feed. */
export interface UpdateInfo {
  /** Marketing version of the latest release, without the leading `v`. */
  version: string;
  /** GitHub Releases page to send the user to for the download. */
  url: string;
  /** Release notes (markdown); may be empty. */
  notes: string;
}

/** Scope of a CLAUDE.md / memory file in the Claude config viewer. */
export type ClaudeConfigScope = "global" | "project" | "memory";

/** One editable Claude instruction/memory file surfaced in the config modal. */
export interface ClaudeConfigFile {
  /** Absolute path on disk. */
  path: string;
  /** Friendly label (home dir tildified). */
  label: string;
  scope: ClaudeConfigScope;
  /** Current contents; "" when the file doesn't exist yet. */
  text: string;
  /** Whether the file currently exists on disk (false → editing creates it). */
  exists: boolean;
}

/**
 * The full set of files that shape Claude's behaviour for a project, resolved
 * for the config viewer: the global user file, the project CLAUDE.md cascade
 * (cwd up to root), and the per-project memory store.
 */
export interface ClaudeConfigBundle {
  global: ClaudeConfigFile;
  project: ClaudeConfigFile[];
  memory: ClaudeConfigFile[];
}

export interface TerminalAppearance {
  /** `#rrggbb` */
  background: string;
  dark: boolean;
}

/** One coalesced burst of pty output for a terminal id. */
export interface TerminalChunk {
  id: string;
  data: string;
  /** Per-pty emission order; absent on messages main writes outside the pty
   *  stream (spawn failures). */
  seq?: number;
}

/** A pty's rendered screen + scrollback as escape sequences, and the seq of the
 *  last chunk it already includes. */
export interface TerminalSnapshot {
  data: string;
  seq: number;
}

/** One live pty as reported to the sessions dashboard. */
export interface TerminalInfo {
  id: string;
  cwd: string;
  pid: number;
}

/**
 * What main sees on one terminal's screen right now — the debug menu's "copy
 * terminal frame". Everything here is read off the headless emulator main keeps
 * for every pty, which is the same screen the composer's gating reads, so a
 * copied frame says exactly why send was enabled or disabled at that moment.
 */
export interface TerminalDebugFrame {
  id: string;
  /** False when no pty is running under `id` — every other field is then empty. */
  running: boolean;
  /** The size main's emulator (and the pty) believe they have. */
  cols: number;
  rows: number;
  /** The rendered screen as plain text rows. */
  screen: string[];
  inputState: TerminalInputState;
  /** The non-empty lines the classifier actually looked at. */
  matchedLines: string[];
  /** An agent process is alive under this pty. */
  agentLive: boolean;
  /** Claude's "esc to interrupt" hint is on screen. */
  busy: boolean;
}

/** A worktree's scratchpad payload (durable notepad, persisted to ~/.plan). */
export interface ScratchData {
  content: string;
  /** CodeMirror language id (e.g. "json", "javascript"), or "plaintext". */
  language: string;
}

/**
 * One stashed thought in a chat's Notes pane — a prompt you want to send later,
 * or a snippet captured off a selection. `source` is only set when the note was
 * captured from a surface (the label that surface reported), never guessed.
 */
export interface SessionNote {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
  source?: string;
}

/** A project's note stash, keyed by chat session id. */
export interface NotesData {
  sessions: Record<string, SessionNote[]>;
}

/**
 * What kind of target an "Open in…" app expects: a terminal takes a working
 * directory (never a file), a file manager reveals rather than opens, an
 * editor takes the path as given, a viewer takes only a file.
 */
export type ExternalAppKind = "editor" | "terminal" | "file-manager" | "viewer";

/** An app confirmed installed, offered in the "Open in…" menu. */
export interface ExternalApp {
  id: string;
  label: string;
  kind: ExternalAppKind;
  /** file:// URL of the bundle's real icon; null when it couldn't be read. */
  icon: string | null;
}

/**
 * A file path Claude wrote in its reply, checked against the disk. `project`
 * lies inside the workspace (so the file viewer can open it); `outside` exists
 * but belongs to no workspace path the viewer can address.
 */
export type FileRefLocation = {
  absPath: string;
  line: number | null;
  col: number | null;
} & ({ kind: "project"; relPath: string } | { kind: "outside" });

export const PROJECT_FILE_LIMIT = 20000;

export interface ProjectFileIndex {
  files: string[];
  truncated: boolean;
}

/** One project file read for the viewer. */
export interface ProjectFile {
  text: string;
  truncated: boolean;
  binary: boolean;
}

/**
 * A file the agent sent the user, as much of it as one bounded read returns.
 * `text` holds UTF-8 content only for `kind: "text"`; an image is left on disk
 * for the renderer to load by URL, and a binary is never read past the probe.
 */
export interface SentFile {
  /** Size on disk, from stat — known for every kind, including binaries. */
  size: number;
  mtimeMs: number;
  kind: "text" | "image" | "binary";
  /** file:// URL for `kind: "image"`, empty otherwise. */
  url: string;
  /** Head of the file, cut at a line boundary. Empty unless `kind: "text"`. */
  text: string;
  /** Whether `text` is the whole file — false when the byte cap cut it short. */
  complete: boolean;
}

/**
 * Switcher trigger codes that MAIN forwards to the renderer as
 * "switcher:cycle" IPC (from before-input-event). Single source of truth for
 * both sides of the contract: main derives its forwarding rules from this
 * list (a Record keyed by SwitcherForwardedCode — adding a code here without
 * a rule is a compile error), and the renderer suppresses native-keydown
 * cycling for exactly these codes so main's forward is the ONLY cycle driver.
 * One keystroke must never step twice.
 */
export const SWITCHER_FORWARDED_CODES = ["Tab", "Backquote", "Digit1"] as const;
export type SwitcherForwardedCode = (typeof SWITCHER_FORWARDED_CODES)[number];

/** One phase of a macOS two-finger trackpad scroll gesture (finger contact
 *  only — momentum is never reported). `x`/`y` are CSS px in the window;
 *  deltas are points in DOM wheel convention (positive = scroll right/down). */
export type SwipeGestureEvent =
  | { phase: "begin"; x: number; y: number; dx: number; dy: number }
  | { phase: "update"; dx: number; dy: number }
  | { phase: "end" }
  | { phase: "cancel" };

export type {
  SemanticDiffOperation,
  SemanticDiffFold,
} from "@plannotator/sem-jiff";
export type { LineMove } from "../../../../shared/lib/diff/diff-moves";

export interface SemanticReport {
  path: string;
  language: string | null;
  oldText: string;
  newText: string;
  oldLines: number;
  newLines: number;
  ms: number;
  lineMoves: import("../../../../shared/lib/diff/diff-moves").LineMove[];
  operations: import("@plannotator/sem-jiff").SemanticDiffOperation[];
  folds: import("@plannotator/sem-jiff").SemanticDiffFold[];
  diagnostics: {
    pass: string;
    ms: number;
    status: string;
    reason?: string;
  }[];
  patch: string;
  summary: {
    counts: Record<string, number | undefined>;
    lines: { read: number; skim: number };
    read: number[];
    skim: number[];
  } | null;
}

export interface SemanticWorkerRequest {
  id: number;
  path: string;
  oldText: string;
  newText: string;
}

export type SemanticWorkerResponse =
  | { id: number; ok: true; report: SemanticReport }
  | { id: number; ok: false; error: string };

export type PreviewOpenResult =
  | {
      ok: true;
      id: string;
      url: string;
      /** Null for HTML. Paths are relative to the MDX file's package. */
      mdx: { stylesheet: string | null; stylesheets: string[] } | null;
    }
  | { ok: false; error: string };

export type PreviewEvent =
  | { kind: "start"; id: string }
  | { kind: "issue"; id: string; message: string }
  | { kind: "navigate"; id: string; url: string }
  /** A shortcut pressed while a preview page has the keyboard. */
  | {
      kind: "key";
      type: "keydown" | "keyup";
      key: string;
      code: string;
      ctrlKey: boolean;
      metaKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
      repeat: boolean;
    };
