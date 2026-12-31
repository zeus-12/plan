import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  shell,
} from "electron";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { setFlagsFromString } from "v8";
import { writeFile } from "fs/promises";
import {
  listProjectEncodeds,
  resolveProjectCwd,
  primeProjectCwd,
  moveSessionTranscript,
} from "./providers/claude-code/projects";
import {
  inProjectDirs,
  latestActivity,
  listSessions,
  sessionFilePath,
} from "./providers/claude-code/sessions";
import { pathExists } from "@/main/fs/fs-util";
import { resolveWorkspaceCwd } from "@/main/worktrees/workspace";
import { encodeCwd } from "./providers/claude-code/encoding";
import {
  getManualCwds,
  addManualCwd,
  getArchivedEncoded,
  setArchived,
  getArchivedSessions,
  setSessionArchived,
  getSessionNames,
  setSessionName,
} from "@/main/store/manual-projects";
import {
  createChatFolder,
  dropChatFoldersFor,
  listChatFolders,
  moveChatToFolder,
  removeChatFromFolders,
  renameChatFolder,
  setChatFolderCollapsed,
  ungroupChatFolder,
} from "@/main/store/chat-folders";
import {
  readClaudeConfig,
  writeClaudeConfig,
} from "./providers/claude-code/instructions";
import {
  bridgePreviews,
  closeAllPreviews,
  closePreview,
  openInPreview,
  openPreview,
  setPreviewStylesheet,
} from "@/main/preview/preview";
import {
  handleHtmlScheme,
  registerHtmlScheme,
} from "@/main/preview/html-preview";
import { readScratch, writeScratch } from "@/main/store/scratch-store";
import { readNotes, writeNotes } from "@/main/store/notes-store";
import {
  listExternalApps,
  openInExternalApp,
  openPathInExternalApp,
  viewersForPath,
  viewersForTarget,
  resolveTargetPath,
} from "@/main/app/external-apps";
import type {
  ProjectEntry,
  SessionEvent,
  SessionListEntry,
  SwitcherForwardedCode,
} from "@/common/shared-types";
import type {
  IpcEventContract,
  IpcInvokeContract,
  IpcSendContract,
} from "@/common/ipc-contract";
import { chatTerminalId, isChatTerminalId } from "@/common/terminal-ids";
import {
  QUIT_PROMPT_CONFIRM,
  QUIT_PROMPT_TITLE,
  quitPromptDetail,
  type QuitAnswer,
  type RunningCounts,
} from "@/common/quit-prompt";
import {
  setCallbacks,
  startWatching,
  startRootWatch,
  stopAll,
} from "./providers/claude-code/watcher";
import {
  setWorktreeCallbacks,
  startWorktreeWatch,
  stopWorktreeWatch,
  stopAllWorktreeWatches,
} from "@/main/worktrees/worktree-watcher";
import {
  dropTranscripts,
  readSessionDelta,
  readToolOutput,
} from "./providers/claude-code/transcript";
import {
  loadFindText,
  saveFindText,
  sweepSnapshots,
} from "./providers/claude-code/transcript-cache";
import { markSessionMovedAway } from "./providers/claude-code/reaper";
import { getFileContents, getFileView } from "@/main/fs/file-contents";
import { getSemanticDiff } from "@/main/git/semantic-diff";
import {
  listPrs,
  getPrMeta,
  getPrConversation,
  getPrDiff,
  getPrHeadSha,
  getPrFileView,
} from "@/main/git/github";
import { getFileImageDiff } from "@/main/fs/file-media";
import {
  invalidateFileList,
  listProjectFiles,
  readProjectFile,
  resolveProjectFilePath,
  searchProjectFiles,
} from "@/main/fs/project-files";
import { readSentFile } from "@/main/fs/sent-file";
import { locateFileRef } from "@/main/fs/file-refs";
import { listSkills } from "./providers/claude-code/skills";
import { getProjectIcons } from "@/main/fs/project-icons";
import { checkForUpdate } from "@/main/app/updates";
import { watchTrackpadSwipes } from "@/main/app/trackpad-swipe";
import { loginShellPath } from "@/main/terminal/shell-env";
import {
  addTerminalListener,
  openTerminal,
  writeTerminal,
  isTerminalRunning,
  resizeTerminal,
  setTerminalAppearance,
  killTerminal,
  killAllTerminals,
  listTerminals,
} from "@/main/terminal/terminal";
import { terminalDebugFrame } from "@/main/debug/terminal-frame";
import {
  approvalChatIds,
  busyChatIds,
  chatEngineDescriptors,
  chatStatus,
  listenToChats,
  probeChatApproval,
  rekeyChat,
  sendKeysToChat,
  sendToChat,
  startChat,
  stopAllChats,
  stopChat,
  stopChatAndWait,
} from "./providers/registry";
import {
  applyPatch,
  commit as gitCommit,
  discardAll,
  discardFile,
  discoverRepos,
  remoteBranchesByRepo,
  getBranch,
  getStatus,
  getWorkingTreeDiff,
  invalidateRepoLayout,
  push as gitPush,
  pushPreview as gitPushPreview,
  stageAll,
  stageFile,
  stashAll,
  unstageAll,
  unstageFile,
} from "@/main/git/git";
import {
  blameContents,
  blameRev,
  getCommitDetails,
  isCommitUrl,
} from "@/main/git/git-blame";
import {
  createWorktree,
  removeWorktree,
  listWorktrees,
  listAllWorktrees,
  createWorktreePr,
  addReposToWorktree,
  sweepWorktreeTrash,
} from "@/main/worktrees/worktrees";
import { invalidateExternalWorktrees } from "@/main/worktrees/worktree-discovery";
import {
  getProjectDefaults,
  setProjectDefaults,
  getWorktreeRecord,
  setWorktreeName,
} from "@/main/worktrees/worktrees-store";

// An idle main process never runs a collection on its own, so the garbage from
// parsing transcripts (hundreds of MB at launch) stayed resident until quit.
setFlagsFromString("--optimize-for-size");

registerHtmlScheme();

const isMac = process.platform === "darwin";

let mainWindow: BrowserWindow | null = null;

/** Typed main→renderer push — the channel and payload are checked against
 *  IpcEventContract, the same contract the preload subscriptions derive from. */
function sendToRenderer<K extends keyof IpcEventContract>(
  channel: K,
  ...args: IpcEventContract[K]
) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, ...args);
}

// ── Menu ───────────────────────────────────────────────────────────

const switcherModifierOk: Record<
  SwitcherForwardedCode,
  (input: Electron.Input) => boolean
> = {
  Tab: (input) => input.control && !input.meta,
  Backquote: (input) => input.control && !input.meta,
  Digit1: (input) => input.control && !input.meta,
};

function buildMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "Edit",
      submenu: [
        { role: "undo" as const },
        { role: "redo" as const },
        { type: "separator" as const },
        { role: "cut" as const },
        { role: "copy" as const },
        { role: "paste" as const },
        { role: "selectAll" as const },
      ],
    },
    {
      label: "View",
      submenu: [
        // Custom Reload (not role: "reload") so ⌘R doesn't reload directly: the
        // accelerator forwards to the renderer, which force-refreshes a data
        // page (PR view) if one claims it, else does the ordinary full reload.
        // A menu accelerator is the reliable, focus-independent path — and it
        // consumes the key, so we avoid preventDefault in before-input-event
        // (which swallows subsequent keyUps on macOS).
        {
          label: "Reload",
          accelerator: "CmdOrCtrl+R",
          click: () => sendToRenderer("app:reload-request"),
        },
        { role: "toggleDevTools" as const },
        { type: "separator" as const },
        { role: "resetZoom" as const },
        { role: "zoomIn" as const },
        { role: "zoomOut" as const },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" as const },
        { role: "zoom" as const },
        ...(isMac
          ? [{ type: "separator" as const }, { role: "front" as const }]
          : [{ role: "close" as const }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── Window ─────────────────────────────────────────────────────────

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1000,
    minHeight: 600,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#09090b" : "#fafafa",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      sandbox: false,
      // Transcript images are shown via <img src="file://…"> from their local
      // path, which the dev server's http origin would block.
      webSecurity: app.isPackaged || !process.env.ELECTRON_RENDERER_URL,
    },
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    win.loadFile(join(__dirname, "../renderer/index.html"));
  }

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  // Markdown links (target=_blank) open in the user's real browser, not a
  // blank Electron window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (openInPreview(url)) return { action: "deny" };
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  // Ctrl+Tab (sessions) / Ctrl+` or Ctrl+1 (projects) switcher; Shift reverses direction.
  // Chromium swallows plain Ctrl+Tab before the page's keydown sees it, and a
  // macOS menu accelerator for Tab is unreliable (often consumed by AppKit
  // without firing). before-input-event is the dependable interception point:
  // it fires before the page, so we forward a cycle to the renderer, which owns
  // the modal and commits when the user releases Ctrl.
  //
  // We deliberately do NOT use globalShortcut here: a global hotkey fires once
  // per physical press and never repeats, so holding the key couldn't cycle.
  // before-input-event receives the OS key-repeat stream (repeated keyDowns
  // while held) — so holding the trigger auto-cycles, and it stops the instant
  // the key is released.
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.alt) return;
    const modifierOk = Object.hasOwn(switcherModifierOk, input.code)
      ? switcherModifierOk[input.code as SwitcherForwardedCode]
      : undefined;
    if (modifierOk?.(input)) {
      // Do NOT event.preventDefault() here. On macOS, preventing this keyDown
      // stops Chromium from delivering ANY subsequent keyUps to the app — main
      // and renderer alike — including the Control release that commits the
      // switcher, which then hangs open (observed empirically; keyDowns kept
      // arriving while every keyUp vanished). Forward-only is safe: the
      // renderer preventDefaults these combos in its capture-phase keydown and
      // cycles ONLY from this forward (never from the native keydown — see
      // SWITCHER_FORWARDED_CODES usage in use-tab-switcher.ts), so a keystroke
      // that reaches both paths still steps exactly once.
      sendToRenderer("switcher:cycle", { key: input.code, shift: input.shift });
    }
  });

  bridgePreviews(win);

  if (isMac)
    watchTrackpadSwipes(win, (e) => {
      if (mainWindow === win) sendToRenderer("swipe:gesture", e);
    });

  mainWindow = win;
  return win;
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ── Quit confirmation ──────────────────────────────────────────────

/** How long main waits for the renderer to acknowledge the quit request
 *  before falling back to the native dialog. Only covers the round trip —
 *  once acknowledged, the user gets unlimited time to answer. */
const QUIT_ACK_TIMEOUT_MS = 2000;

let quitApproved = false;
let quitPromptOpen = false;
let quitPrompt: { id: string; answer: (a: QuitAnswer) => void } | null = null;

function runningCounts(): RunningCounts {
  const ids = listTerminals().map((t) => t.id);
  const chats = ids.filter(isChatTerminalId).length;
  return { chats, terminals: ids.length - chats };
}

/** Resolves "unavailable" when the renderer can't be asked — no window, a
 *  gone render process, or no acknowledgement — so quitting never depends on
 *  a window that isn't there to answer. */
function askRendererToConfirmQuit(
  counts: RunningCounts,
): Promise<"quit" | "cancel" | "unavailable"> {
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isCrashed())
    return Promise.resolve("unavailable");

  focusMainWindow();
  // Held directly: reading win.webContents again would throw once the window
  // is destroyed, which is exactly when the cleanup below runs.
  const wc = win.webContents;
  const id = randomUUID();
  return new Promise((resolve) => {
    const gone = () => settle("unavailable");
    const timer = setTimeout(() => settle("unavailable"), QUIT_ACK_TIMEOUT_MS);

    const settle = (result: "quit" | "cancel" | "unavailable") => {
      if (quitPrompt?.id !== id) return;
      quitPrompt = null;
      clearTimeout(timer);
      wc.off("destroyed", gone);
      wc.off("render-process-gone", gone);
      resolve(result);
    };

    quitPrompt = {
      id,
      answer: (a) => {
        if (a === "ack") clearTimeout(timer);
        else settle(a);
      },
    };
    wc.once("destroyed", gone);
    wc.once("render-process-gone", gone);
    sendToRenderer("app:confirm-quit", { id, ...counts });
  });
}

async function nativeConfirmQuit(counts: RunningCounts): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: "question",
    buttons: [QUIT_PROMPT_CONFIRM, "Cancel"],
    defaultId: 1,
    cancelId: 1,
    message: QUIT_PROMPT_TITLE,
    detail: quitPromptDetail(counts),
  });
  return response === 0;
}

async function confirmQuit(): Promise<boolean> {
  const counts = runningCounts();
  const answer = await askRendererToConfirmQuit(counts);
  if (answer !== "unavailable") return answer === "quit";
  return nativeConfirmQuit(counts);
}

// ── Session listing ────────────────────────────────────────────────

/**
 * claude-sessions gives the fs-only entries; the archived flag and the
 * user-assigned name live in the manual-projects store, layered on here —
 * same split as RawSessionListEntry/SessionListEntry.
 */
async function listSessionsForProject(
  encoded: string,
): Promise<SessionListEntry[]> {
  const [entries, archivedIds, names] = await Promise.all([
    listSessions(encoded),
    getArchivedSessions(),
    getSessionNames(),
  ]);
  const archived = new Set(archivedIds);
  return entries.map((e) => ({
    ...e,
    archived: archived.has(e.sessionId),
    // A user-assigned name wins over the derived title.
    title: names[e.sessionId] ?? e.derivedTitle,
  }));
}

// Mirrors "session:move" per chat: the source `claude` must exit before its
// transcript moves, or it re-flushes a stub at the old path.
async function archiveWorktreeChatsToProject(
  worktreeEncoded: string,
  projectEncoded: string,
): Promise<void> {
  if (worktreeEncoded === projectEncoded) return;
  const sessions = await listSessions(worktreeEncoded);
  await Promise.all(
    sessions.map(async (s) => {
      await stopChatAndWait(chatTerminalId(worktreeEncoded, s.sessionId));
      await moveSessionTranscript(s.sessionId, worktreeEncoded, projectEncoded);
      markSessionMovedAway(worktreeEncoded, s.sessionId);
      await setSessionArchived(s.sessionId, true);
    }),
  );
  await dropChatFoldersFor(worktreeEncoded);
  const moved = new Set(
    sessions.map((s) => sessionFilePath(projectEncoded, s.sessionId)),
  );
  const inWorktree = inProjectDirs([worktreeEncoded]);
  await dropTranscripts((p) => inWorktree(p) || moved.has(p));
}

// ── IPC ─────────────────────────────────────────────────────────────

// Only manually-added projects are shown (persisted in plan-desktop.json), so
// the sidebar starts empty and the user curates it via "Add project". Sessions
// for each still come from ~/.claude/projects/<encoded>. `mtimeMs` is the
// latest session activity so the sidebar can sort most-recent-first.
async function listAllProjects(): Promise<ProjectEntry[]> {
  const [manualCwds, archivedEncoded] = await Promise.all([
    getManualCwds(),
    getArchivedEncoded(),
  ]);
  const archived = new Set(archivedEncoded);
  return Promise.all(
    manualCwds.map(async (cwd) => {
      const encoded = encodeCwd(cwd);
      // A manually-added project's cwd is the exact folder the user picked —
      // it's authoritative. Seed the cache with it so resolveProjectCwd hands
      // back this root rather than re-deriving a path from the newest session
      // JSONL (which can land on an inner subfolder when the project root has
      // no session of its own, or when the lossy encoding shares a bucket).
      primeProjectCwd(encoded, cwd);
      return {
        encoded,
        cwd,
        mtimeMs: await latestActivity(encoded),
        archived: archived.has(encoded),
      };
    }),
  );
}

// Every invoke channel's handler, keyed and typed by the contract: a missing
// or mistyped entry — or one whose result disagrees with what the renderer
// will see — is a compile error, not a runtime surprise.
const invokeHandlers: {
  [K in keyof IpcInvokeContract]: (
    event: Electron.IpcMainInvokeEvent,
    ...args: IpcInvokeContract[K]["args"]
  ) => IpcInvokeContract[K]["result"] | Promise<IpcInvokeContract[K]["result"]>;
} = {
  "projects:list": () => listAllProjects(),
  "projects:icons": (_e, encodeds) => getProjectIcons(encodeds),

  "projects:addManual": async (event) => {
    const win =
      BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
    const res = await dialog.showOpenDialog(
      win ?? new BrowserWindow({ show: false }),
      {
        title: "Add project",
        properties: ["openDirectory", "createDirectory"],
      },
    );
    if (res.canceled || res.filePaths.length === 0) return null;
    const cwd = res.filePaths[0];
    await addManualCwd(cwd);
    return { encoded: encodeCwd(cwd), cwd, mtimeMs: 0, archived: false };
  },

  "projects:setArchived": async (_e, encoded, archived) => {
    await setArchived(encoded, archived);
    if (archived) {
      const worktrees = await listWorktrees(encoded);
      await dropTranscripts(
        inProjectDirs([encoded, ...worktrees.map((w) => w.encoded)]),
      );
    }
    return { ok: true };
  },
  "projects:listSessions": (_e, encoded) => listSessionsForProject(encoded),
  "sessions:setArchived": async (_e, encoded, sessionId, archived) => {
    await setSessionArchived(sessionId, archived);
    if (archived) {
      await removeChatFromFolders(sessionId);
      const filePath = sessionFilePath(encoded, sessionId);
      await dropTranscripts((p) => p === filePath);
    }
    return { ok: true };
  },
  "sessions:rename": async (_e, sessionId, name) => {
    await setSessionName(sessionId, name);
    return { ok: true };
  },
  "chatFolders:list": (_e, encoded) => listChatFolders(encoded),
  "chatFolders:create": (_e, encoded, name, sessionId) =>
    createChatFolder(encoded, name, sessionId),
  "chatFolders:rename": (_e, encoded, folderId, name) =>
    renameChatFolder(encoded, folderId, name),
  "chatFolders:setCollapsed": (_e, encoded, folderId, collapsed) =>
    setChatFolderCollapsed(encoded, folderId, collapsed),
  "chatFolders:ungroup": (_e, encoded, folderId) =>
    ungroupChatFolder(encoded, folderId),
  "chatFolders:moveChat": (_e, encoded, sessionId, folderId) =>
    moveChatToFolder(encoded, sessionId, folderId),

  "session:move": async (_e, sessionId, fromEncoded, toEncoded) => {
    // Kill the source chat's `claude` and WAIT for it to exit before moving the
    // transcript — a live `claude` writes to a path derived from its cwd, so
    // the sooner it's gone the smaller the ghost window. But the kill can't be
    // a guarantee: claude runs under the pty's shell (SIGHUP doesn't reliably
    // reap it) and may flush one last state snapshot after the rename, leaving
    // a message-less stub at the old path. markSessionMovedAway arms the
    // deterministic reaper that neutralizes that ghost (see session-reaper).
    await stopChatAndWait(chatTerminalId(fromEncoded, sessionId));
    await moveSessionTranscript(sessionId, fromEncoded, toEncoded);
    if (fromEncoded !== toEncoded) {
      markSessionMovedAway(fromEncoded, sessionId);
      await removeChatFromFolders(sessionId);
      const oldPath = sessionFilePath(fromEncoded, sessionId);
      await dropTranscripts((p) => p === oldPath);
    }
  },

  "session:read": async (_e, encoded, sessionId, client) => {
    try {
      return await readSessionDelta(
        sessionFilePath(encoded, sessionId),
        client,
      );
    } catch {
      return null;
    }
  },

  "session:toolOutput": (_e, encoded, sessionId, toolUseId, digest) =>
    readToolOutput(sessionFilePath(encoded, sessionId), toolUseId, digest),

  "session:findText:load": (_e, encoded, sessionId, version) =>
    loadFindText(sessionFilePath(encoded, sessionId), version),
  "session:findText:save": (_e, encoded, sessionId, version, seq, entries) =>
    saveFindText(sessionFilePath(encoded, sessionId), version, seq, entries),

  "project:diff": async (_e, encoded, subPath = "") =>
    getWorkingTreeDiff(await resolveWorkspaceCwd(encoded, subPath)),
  "project:fileContents": (_e, encoded, oldPath, newPath, subPath = "") =>
    getFileContents(encoded, oldPath, newPath, subPath),
  "project:fileView": (_e, encoded, path, mode, subPath = "") =>
    getFileView(encoded, path, mode, subPath),
  "project:semanticDiff": (_e, encoded, path, mode, subPath, priority) =>
    getSemanticDiff(encoded, path, mode, subPath, priority),
  "project:fileImageDiff": (_e, encoded, path, mode, subPath = "") =>
    getFileImageDiff(encoded, path, mode, subPath),

  "github:listPrs": (_e, encoded, subPath = "") => listPrs(encoded, subPath),
  "github:prMeta": (_e, encoded, subPath, number) =>
    getPrMeta(encoded, subPath, number),
  "github:prConversation": (_e, encoded, subPath, number) =>
    getPrConversation(encoded, subPath, number),
  "github:prDiff": (_e, encoded, subPath, number) =>
    getPrDiff(encoded, subPath, number),
  "github:prHeadSha": (_e, encoded, subPath, number) =>
    getPrHeadSha(encoded, subPath, number),
  "github:prFileView": (_e, encoded, subPath, headSha, newPath) =>
    getPrFileView(encoded, subPath, headSha, newPath),

  "files:list": (_e, encoded) => listProjectFiles(encoded),
  "files:read": (_e, encoded, relPath) => readProjectFile(encoded, relPath),
  "files:path": (_e, encoded, relPath) =>
    resolveProjectFilePath(encoded, relPath),
  "preview:open": (_e, encoded, relPath) => openPreview(encoded, relPath),
  "preview:setStylesheet": (_e, encoded, relPath, stylesheet) =>
    setPreviewStylesheet(encoded, relPath, stylesheet),
  "files:readSent": (_e, path) => readSentFile(path),
  "files:locateRef": (_e, encoded, candidates) =>
    locateFileRef(encoded, candidates),
  "files:search": async (_e, encoded, query, opts) => {
    // Never let an unexpected throw reject the IPC (which surfaces as an
    // opaque "Search failed" in the UI) — return it as a structured error.
    try {
      return await searchProjectFiles(encoded, query, opts);
    } catch (err) {
      return {
        files: [],
        totalMatches: 0,
        truncated: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
  "skills:list": (_e, encoded) => listSkills(encoded),
  "claudeConfig:read": (_e, encoded) => readClaudeConfig(encoded),
  "claudeConfig:write": (_e, path, text) => writeClaudeConfig(path, text),

  "repos:list": (_e, encoded) => discoverRepos(encoded),
  "repos:branches": (_e, encoded) => remoteBranchesByRepo(encoded),

  // Worktrees
  "worktrees:list": (_e, encoded) => listWorktrees(encoded),
  "worktrees:listAll": () => listAllWorktrees(),
  "worktrees:create": (_e, encoded, input) => createWorktree(encoded, input),
  "worktrees:remove": async (_e, id) => {
    const rec = await getWorktreeRecord(id);
    if (rec)
      await archiveWorktreeChatsToProject(rec.encoded, rec.projectEncoded);
    await removeWorktree(id);
  },
  "worktrees:addRepos": (_e, id, input) => addReposToWorktree(id, input),
  "worktrees:rename": (_e, rootPath, name) => setWorktreeName(rootPath, name),
  "worktrees:createPr": (_e, id, input) => createWorktreePr(id, input),
  "worktrees:getDefaults": (_e, encoded) => getProjectDefaults(encoded),
  "worktrees:setDefaults": (_e, encoded, defaults) =>
    setProjectDefaults(encoded, defaults),

  // Worktree watching is scoped to whatever project workspace is mounted —
  // real repos are heavier to watch than the session JSONL dirs, so we only
  // watch the active one. The renderer calls these on mount/unmount.
  "worktree:watch": (_e, encoded) => {
    void startWorktreeWatch(encoded);
  },
  "worktree:unwatch": (_e, encoded) => {
    stopWorktreeWatch(encoded);
  },

  // Git
  "git:branch": (_e, encoded, subPath = "") => getBranch(encoded, subPath),
  "git:status": (_e, encoded, subPath = "") => getStatus(encoded, subPath),
  "git:stage": (_e, encoded, path, subPath = "") =>
    stageFile(encoded, path, subPath),
  "git:unstage": (_e, encoded, path, subPath = "") =>
    unstageFile(encoded, path, subPath),
  "git:discard": (_e, encoded, path, subPath = "") =>
    discardFile(encoded, path, subPath),
  "git:stageAll": (_e, encoded, subPath = "") => stageAll(encoded, subPath),
  "git:unstageAll": (_e, encoded, subPath = "") => unstageAll(encoded, subPath),
  "git:discardAll": (_e, encoded, subPath = "") => discardAll(encoded, subPath),
  "git:stashAll": (_e, encoded, subPath = "") => stashAll(encoded, subPath),
  "git:pushPreview": (_e, encoded, subPath = "") =>
    gitPushPreview(encoded, subPath),
  "git:push": (_e, encoded, subPath = "") => gitPush(encoded, subPath),
  "git:commit": (_e, encoded, message, subPath = "") =>
    gitCommit(encoded, message, subPath),
  "git:applyPatch": (_e, encoded, patch, mode, subPath = "") =>
    applyPatch(encoded, patch, { mode }, subPath),
  "git:blameContents": (_e, encoded, path, contents) =>
    blameContents(encoded, path, contents),
  "git:blameRev": (_e, encoded, path, rev) => blameRev(encoded, path, rev),
  "git:commitDetails": (_e, encoded, path, hash) =>
    getCommitDetails(encoded, path, hash),
  "git:openCommit": (_e, url) => {
    if (isCommitUrl(url)) void shell.openExternal(url);
  },

  // Chat engines (keyed by chat id) — see main/agents/engine-registry.
  "chat:engines": () => chatEngineDescriptors(),
  "chat:start": (_e, chatId, opts) => startChat(chatId, opts),
  "chat:status": (_e, chatId) => chatStatus(chatId),
  "chat:probeApproval": (_e, chatId) => probeChatApproval(chatId),
  "chat:busyIds": () => busyChatIds(),
  "chat:approvalIds": () => approvalChatIds(),
  "chat:rekey": (_e, oldChatId, newChatId) => rekeyChat(oldChatId, newChatId),

  // Terminal ptys (keyed by terminal id; cwd resolved from encoded)
  "terminal:open": (
    _e,
    id,
    encoded,
    cols,
    rows,
    initialCommand,
    subPath = "",
  ) =>
    openTerminal(id, encoded, cols, rows, initialCommand, subPath, {
      // A chat's pty belongs to its engine — a pane may only attach to one.
      // See the attachOnly note in terminal.ts for what spawning here would do.
      attachOnly: isChatTerminalId(id),
    }),
  "terminal:status": (_e, id) => ({ running: isTerminalRunning(id) }),
  "terminal:list": () => listTerminals(),

  // Write a pasted image to a temp file; the renderer types the path into the
  // terminal (Claude Code reads image paths as attachments).
  "terminal:saveTempImage": async (_e, data, ext) => {
    try {
      const safeExt = /^[a-z0-9]+$/i.test(ext) ? ext : "png";
      const file = join(tmpdir(), `plan-paste-${randomUUID()}.${safeExt}`);
      await writeFile(file, Buffer.from(data));
      return file;
    } catch {
      return null;
    }
  },

  // Does a path still exist on disk? Used to verify a restored draft's pasted
  // images are still present before showing/sending them (the OS can purge tmp).
  "terminal:fileExists": (_e, path) => pathExists(path),

  "terminal:debugFrame": (_e, id) => terminalDebugFrame(id),

  // Update notifier: report whether a newer release exists, and open the
  // download page in the user's browser. We never install — the app is unsigned.
  "updates:check": () => checkForUpdate(),
  "updates:openDownload": (_e, url) => {
    if (/^https:\/\/github\.com\//.test(url)) void shell.openExternal(url);
  },

  // "Open in…": which apps are actually installed, and launching one on a
  // workspace path. See main/external-apps.ts — nothing here is guessed.
  "apps:list": () => listExternalApps(),
  "apps:open": (_e, appId, encoded, relPath, subPath) =>
    openInExternalApp(appId, encoded, relPath, subPath),
  "apps:resolvePath": (_e, encoded, relPath, subPath) =>
    resolveTargetPath(encoded, relPath, subPath),
  "apps:viewersForTarget": (_e, encoded, relPath, subPath) =>
    viewersForTarget(encoded, relPath, subPath),
  "apps:viewersForPath": (_e, path) => viewersForPath(path),
  "apps:openPath": (_e, appId, path, line) =>
    openPathInExternalApp(appId, path, line ?? null),

  // Per-worktree scratchpad: durable notepad content persisted to ~/.plan.
  "scratch:read": (_e, encoded) => readScratch(encoded),
  "scratch:write": (_e, encoded, data) => writeScratch(encoded, data),

  // Per-chat note stash: prompts jotted down for later, persisted to ~/.plan.
  "notes:read": (_e, encoded) => readNotes(encoded),
  "notes:write": (_e, encoded, data) => writeNotes(encoded, data),
};

/** Fire-and-forget channels (`ipcMain.on`), same contract discipline. */
const sendHandlers: {
  [K in keyof IpcSendContract]: (
    event: Electron.IpcMainEvent,
    ...args: IpcSendContract[K]
  ) => void;
} = {
  "chat:send": (_e, chatId, text, imagePaths = []) =>
    sendToChat(chatId, text, imagePaths),
  "chat:sendKeys": (_e, chatId, keys) => sendKeysToChat(chatId, keys),
  "chat:stop": (_e, chatId) => stopChat(chatId),

  "app:quit-response": (_e, id, answer) => {
    if (quitPrompt?.id === id) quitPrompt.answer(answer);
  },

  "preview:close": (_e, id) => closePreview(id),

  "terminal:input": (_e, id, data) => writeTerminal(id, data),
  "terminal:resize": (_e, id, cols, rows) => resizeTerminal(id, cols, rows),
  "terminal:kill": (_e, id) => killTerminal(id),
  "terminal:setAppearance": (_e, appearance) =>
    setTerminalAppearance(appearance),
};

function registerIpc() {
  for (const channel of Object.keys(invokeHandlers) as Array<
    keyof IpcInvokeContract
  >) {
    ipcMain.handle(channel, invokeHandlers[channel]);
  }
  for (const channel of Object.keys(sendHandlers) as Array<
    keyof IpcSendContract
  >) {
    ipcMain.on(channel, sendHandlers[channel]);
  }
}

// ── Watcher → renderer bridge ──────────────────────────────────────

function bridgeWatcher() {
  const send = (e: SessionEvent) => sendToRenderer("watcher:event", e);
  setCallbacks({ onEvent: send });
  setWorktreeCallbacks({
    onEvent: (e) => {
      // The tree changed on disk, so per-project derived caches may be stale
      // (repo layout: git init / checkout dirs; file list: files added or
      // removed). At most one re-derivation per debounced watcher window
      // keeps them honest without heuristics.
      invalidateRepoLayout(e.encoded);
      invalidateFileList(e.encoded);
      invalidateExternalWorktrees(e.encoded);
      send(e);
    },
  });
}

function bridgeTerminal() {
  // Pty-level: the terminal panes' byte stream, and the exit that keeps the
  // sidebar's shell list and the sessions dashboard honest.
  addTerminalListener({
    onData: (chunk) => sendToRenderer("terminal:data", chunk),
    onExit: (id) => sendToRenderer("terminal:exit", id),
  });
  // Chat-level: whichever engine drives a chat reports the same two facts.
  listenToChats({
    onActivity: (chatId, activity) =>
      sendToRenderer("chat:activity", chatId, activity),
    onExit: (chatId) => sendToRenderer("chat:exit", chatId),
  });
}

// ── App lifecycle ──────────────────────────────────────────────────

app.whenReady().then(async () => {
  // A Finder-launched app gets launchd's stock PATH, which lacks Homebrew &
  // co. — adopt the login shell's PATH first, so every later spawn (gh, git,
  // ps) resolves the same binaries a terminal would. Null (unreadable shell)
  // keeps the inherited PATH.
  const loginPath = await loginShellPath();
  if (loginPath) process.env.PATH = loginPath;

  void sweepWorktreeTrash();
  buildMenu();
  registerIpc();
  handleHtmlScheme();
  bridgeWatcher();
  bridgeTerminal();

  createMainWindow();

  // Seed the cwd cache from the authoritative manual-project paths before any
  // terminal:open / files:list IPC can arrive, so those never resolve a project
  // root from session history.
  await listAllProjects().catch(() => {});

  // Auto-watch every existing project, plus the root for new ones. Watcher
  // setup needs only the dir names — never the cwd resolution that used to
  // read every project's newest transcript here at boot.
  for (const encoded of await listProjectEncodeds()) {
    void startWatching(encoded);
  }
  void startRootWatch();
  void sweepSnapshots();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    else focusMainWindow();
  });
});

app.on("window-all-closed", () => {
  // Closing the last window IS the quit intent off macOS, so it skips the
  // confirmation — there'd be no window left to show it in anyway.
  if (!isMac) {
    quitApproved = true;
    app.quit();
  }
});

// ⌘Q and Dock→Quit both land here. The quit is cancelled while the user
// decides, then re-issued once approved; teardown waits for will-quit so a
// declined quit leaves every pty alive.
app.on("before-quit", (e) => {
  if (quitApproved || !app.isPackaged) return;
  e.preventDefault();
  if (quitPromptOpen) return;
  quitPromptOpen = true;
  void confirmQuit().then((ok) => {
    quitPromptOpen = false;
    if (!ok) return;
    quitApproved = true;
    app.quit();
  });
});

app.on("will-quit", () => {
  stopAll();
  closeAllPreviews();
  stopAllWorktreeWatches();
  // Chats first: an engine may hold more than a pty (a protocol connection, a
  // child process of its own), and only it knows how to end its own sessions.
  stopAllChats();
  killAllTerminals();
});
