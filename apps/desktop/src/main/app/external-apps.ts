import { execFile } from "child_process";
import { mkdir, stat } from "fs/promises";
import { dirname, extname, join } from "path";
import { pathToFileURL } from "url";
import type { ExternalApp, ExternalAppKind } from "@/common/shared-types";
import { pathExists } from "@/main/fs/fs-util";
import { PLAN_DIR } from "@/main/store/plan-config";
import { resolveWorkspaceCwd } from "@/main/worktrees/workspace";

/**
 * "Open in…" — launching a project folder or a single file in another macOS
 * app. Which apps exist is answered by the OS (Spotlight, then Launch
 * Services), never by guessing at install paths: an app the user doesn't have
 * must not appear in the menu.
 */

interface AppDefinition {
  id: string;
  label: string;
  /** Candidate bundle ids, best first — editions and rebrands differ. */
  bundleIds: readonly string[];
  kind: ExternalAppKind;
  /**
   * The launcher the app ships INSIDE its bundle, relative to the .app. `open
   * -b` only hands the app a path and lets it decide what to do with it; the
   * CLI takes both the workspace root and the file, so the editor opens the
   * repo with that file focused and the rest of the tree still navigable.
   * Taken from the bundle rather than PATH so it works whether or not the user
   * ever ran the app's "install shell command". Missing at that path → falls
   * back to `open -b`.
   */
  cli?: { path: string; style: CliStyle };
}

/**
 * How a CLI wants "open this file, in this project": VS Code and its forks
 * take the folder positionally and the file behind `--goto`, everything else
 * takes both as plain paths.
 */
type CliStyle = "vscode" | "paths";

function cliArgs(
  style: CliStyle,
  root: string,
  file: string,
  line: number | null,
): string[] {
  const at = line == null ? file : `${file}:${line}`;
  return style === "vscode" ? [root, "--goto", at] : [root, at];
}

/** The launcher every VS Code fork ships, `<bin>` being its own command name. */
const vscodeCli = (bin: string) => ({
  path: `Contents/Resources/app/bin/${bin}`,
  style: "vscode" as const,
});

/**
 * The apps we know how to open things in. Hardcoded, like every editor picker
 * of this kind — the OS can enumerate installed
 * apps but not say which ones are sensible targets for a repo. Entries the
 * user doesn't have are dropped at detection time, so an unused row costs one
 * Spotlight query at startup and nothing after.
 */
const APPS: readonly AppDefinition[] = [
  {
    id: "finder",
    label: "Finder",
    bundleIds: ["com.apple.finder"],
    kind: "file-manager",
  },
  {
    id: "preview",
    label: "Preview",
    bundleIds: ["com.apple.Preview"],
    kind: "viewer",
  },
  {
    id: "quicktime",
    label: "QuickTime Player",
    bundleIds: ["com.apple.QuickTimePlayerX"],
    kind: "viewer",
  },

  {
    id: "cursor",
    label: "Cursor",
    bundleIds: ["com.todesktop.230313mzl4w4u92"],
    kind: "editor",
    cli: vscodeCli("cursor"),
  },
  {
    id: "vscode",
    label: "VS Code",
    bundleIds: ["com.microsoft.VSCode"],
    kind: "editor",
    cli: vscodeCli("code"),
  },
  {
    id: "vscode-insiders",
    label: "VS Code Insiders",
    bundleIds: ["com.microsoft.VSCodeInsiders"],
    kind: "editor",
    cli: vscodeCli("code-insiders"),
  },
  {
    id: "vscodium",
    label: "VSCodium",
    bundleIds: ["com.vscodium", "com.visualstudio.code.oss"],
    kind: "editor",
    cli: vscodeCli("codium"),
  },
  {
    id: "zed",
    label: "Zed",
    bundleIds: ["dev.zed.Zed", "dev.zed.Zed-Preview"],
    kind: "editor",
    cli: { path: "Contents/MacOS/cli", style: "paths" },
  },
  {
    id: "windsurf",
    label: "Windsurf",
    bundleIds: ["com.exafunction.windsurf"],
    kind: "editor",
    cli: vscodeCli("windsurf"),
  },
  {
    id: "sublime",
    label: "Sublime Text",
    bundleIds: ["com.sublimetext.4", "com.sublimetext.3"],
    kind: "editor",
    cli: { path: "Contents/SharedSupport/bin/subl", style: "paths" },
  },
  {
    id: "xcode",
    label: "Xcode",
    bundleIds: ["com.apple.dt.Xcode"],
    kind: "editor",
  },
  {
    id: "idea",
    label: "IntelliJ IDEA",
    bundleIds: ["com.jetbrains.intellij", "com.jetbrains.intellij.ce"],
    kind: "editor",
  },
  {
    id: "webstorm",
    label: "WebStorm",
    bundleIds: ["com.jetbrains.WebStorm"],
    kind: "editor",
  },
  {
    id: "pycharm",
    label: "PyCharm",
    bundleIds: ["com.jetbrains.pycharm", "com.jetbrains.pycharm.ce"],
    kind: "editor",
  },
  {
    id: "goland",
    label: "GoLand",
    bundleIds: ["com.jetbrains.goland"],
    kind: "editor",
  },
  {
    id: "rustrover",
    label: "RustRover",
    bundleIds: ["com.jetbrains.rustrover"],
    kind: "editor",
  },
  {
    id: "phpstorm",
    label: "PhpStorm",
    bundleIds: ["com.jetbrains.PhpStorm"],
    kind: "editor",
  },
  {
    id: "rubymine",
    label: "RubyMine",
    bundleIds: ["com.jetbrains.rubymine"],
    kind: "editor",
  },
  {
    id: "clion",
    label: "CLion",
    bundleIds: ["com.jetbrains.CLion"],
    kind: "editor",
  },
  {
    id: "rider",
    label: "Rider",
    bundleIds: ["com.jetbrains.rider"],
    kind: "editor",
  },
  {
    id: "datagrip",
    label: "DataGrip",
    bundleIds: ["com.jetbrains.datagrip"],
    kind: "editor",
  },

  {
    id: "ghostty",
    label: "Ghostty",
    bundleIds: ["com.mitchellh.ghostty"],
    kind: "terminal",
  },
  {
    id: "terminal",
    label: "Terminal",
    bundleIds: ["com.apple.Terminal"],
    kind: "terminal",
  },
  {
    id: "iterm",
    label: "iTerm",
    bundleIds: ["com.googlecode.iterm2"],
    kind: "terminal",
  },
  {
    id: "warp",
    label: "Warp",
    bundleIds: ["dev.warp.Warp-Stable"],
    kind: "terminal",
  },
  {
    id: "wezterm",
    label: "WezTerm",
    bundleIds: ["com.github.wez.wezterm"],
    kind: "terminal",
  },
  {
    id: "kitty",
    label: "kitty",
    bundleIds: ["net.kovidgoyal.kitty"],
    kind: "terminal",
  },
  {
    id: "alacritty",
    label: "Alacritty",
    bundleIds: ["org.alacritty"],
    kind: "terminal",
  },
];

function run(
  cmd: string,
  args: string[],
): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000 }, (err, stdout) =>
      resolve({ ok: !err, stdout: stdout ?? "" }),
    );
  });
}

/** The app bundle's path, via Spotlight. Null when it isn't indexed. */
async function bundlePath(bundleId: string): Promise<string | null> {
  const r = await run("mdfind", [`kMDItemCFBundleIdentifier == '${bundleId}'`]);
  const first = r.stdout.split("\n")[0]?.trim();
  return r.ok && first?.endsWith(".app") ? first : null;
}

/**
 * Whether Launch Services can resolve the bundle id. `open -R` with no file
 * operand only validates the app — it does not launch it — so this is a safe
 * fallback for apps Spotlight hasn't indexed (indexing disabled, unusual
 * install location).
 */
async function isRegistered(bundleId: string): Promise<boolean> {
  return (await run("/usr/bin/open", ["-Rb", bundleId])).ok;
}

/** Converted app icons, one PNG per app id, refreshed on each detection. */
const ICON_DIR = join(PLAN_DIR, "icons", "apps");

async function plistValue(
  appPath: string,
  key: string,
): Promise<string | null> {
  const r = await run("/usr/libexec/PlistBuddy", [
    "-c",
    `Print :${key}`,
    join(appPath, "Contents", "Info.plist"),
  ]);
  const value = r.stdout.trim();
  return r.ok && value ? value : null;
}

/**
 * The bundle's .icns file. `CFBundleIconFile` is the declared name, with or
 * without the extension; `CFBundleIconName` is the modern asset-catalog key,
 * which usually still ships a matching loose .icns beside it.
 */
async function icnsPath(appPath: string): Promise<string | null> {
  const names = [
    await plistValue(appPath, "CFBundleIconFile"),
    await plistValue(appPath, "CFBundleIconName"),
  ];
  for (const name of names) {
    if (!name) continue;
    const file = join(
      appPath,
      "Contents",
      "Resources",
      name.endsWith(".icns") ? name : `${name}.icns`,
    );
    if (await pathExists(file)) return file;
  }
  return null;
}

/**
 * The app's real icon as a file:// URL, or null when the bundle keeps it only
 * in a compiled asset catalog (nothing loose to convert) — the menu then shows
 * a neutral placeholder rather than some other app's icon.
 *
 * Electron's `app.getFileIcon` is NOT usable here: on macOS it returns the same
 * generic placeholder for every .app (byte-identical output for Finder, Cursor,
 * Zed and Ghostty alike), so it can't distinguish the apps it's meant to.
 */
async function iconUrl(id: string, appPath: string): Promise<string | null> {
  const icns = await icnsPath(appPath);
  if (!icns) return null;
  try {
    await mkdir(ICON_DIR, { recursive: true });
    const png = join(ICON_DIR, `${id}.png`);
    const r = await run("sips", [
      "-s",
      "format",
      "png",
      "-Z",
      "64",
      icns,
      "--out",
      png,
    ]);
    if (!r.ok || !(await pathExists(png))) return null;
    // Bust the renderer's cache when the app updates its icon.
    const stamp = (await stat(icns)).mtimeMs;
    return `${pathToFileURL(png).href}?v=${Math.round(stamp)}`;
  } catch {
    return null;
  }
}

const CLAIMS_SCRIPT = `
ObjC.import("AppKit");
function run(paths) {
  const claims = {};
  for (const path of paths) {
    const apps = $.NSWorkspace.sharedWorkspace.URLsForApplicationsToOpenURL(
      $.NSURL.fileURLWithPath(path),
    );
    const ids = [];
    for (let i = 0; i < apps.count; i++) {
      const bundle = $.NSBundle.bundleWithURL(apps.objectAtIndex(i));
      if (!bundle.isNil()) ids.push(ObjC.unwrap(bundle.bundleIdentifier));
    }
    claims[path] = ids;
  }
  return JSON.stringify(claims);
}`;

type Claims = Record<string, string[]>;

async function askClaims(paths: string[]): Promise<Claims | null> {
  const r = await run("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    CLAIMS_SCRIPT,
    ...paths,
  ]);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.stdout) as Claims;
  } catch {
    return null;
  }
}

type ClaimAnswer = string[] | null;

const claimed = new Map<
  string,
  { stamp: string; asked: Promise<ClaimAnswer> }
>();
let waiting: { path: string; answer: (ids: ClaimAnswer) => void }[] = [];
let asking = false;

async function drainWaiting() {
  asking = true;
  while (waiting.length > 0) {
    const batch = waiting;
    waiting = [];
    const claims = await askClaims([...new Set(batch.map((w) => w.path))]);
    for (const { path, answer } of batch) answer(claims?.[path] ?? null);
  }
  asking = false;
}

/** Bundle ids of the apps that open `path`; null when the OS didn't answer. `stamp` changes when the file does. */
function claimingBundleIds(path: string, stamp: string): Promise<ClaimAnswer> {
  const known = claimed.get(path);
  if (known?.stamp === stamp) return known.asked;
  const asked = new Promise<ClaimAnswer>((answer) => {
    waiting.push({ path, answer });
    if (!asking) void drainWaiting();
  });
  claimed.set(path, { stamp, asked });
  void asked.then((ids) => {
    if (ids === null && claimed.get(path)?.asked === asked)
      claimed.delete(path);
  });
  return asked;
}

// Launch Services types these as MPEG transport streams, so media players claim TypeScript sources.
const TYPESCRIPT_EXTENSIONS = new Set([".ts", ".mts"]);

interface Resolved extends ExternalApp {
  bundleId: string;
  /** Absolute path to the in-bundle launcher, when the bundle ships one. */
  cli: { command: string; style: CliStyle } | null;
}

async function resolveCli(
  def: AppDefinition,
  appPath: string,
): Promise<Resolved["cli"]> {
  if (!def.cli) return null;
  const command = join(appPath, def.cli.path);
  if (!(await pathExists(command))) return null;
  return { command, style: def.cli.style };
}

async function resolve(def: AppDefinition): Promise<Resolved | null> {
  for (const bundleId of def.bundleIds) {
    const path = await bundlePath(bundleId);
    if (path) {
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        bundleId,
        icon: await iconUrl(def.id, path),
        cli: await resolveCli(def, path),
      };
    }
    if (await isRegistered(bundleId)) {
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        bundleId,
        icon: null,
        cli: null,
      };
    }
  }
  return null;
}

let detected: Promise<Resolved[]> | null = null;

function detect(): Promise<Resolved[]> {
  detected ??= Promise.all(APPS.map(resolve))
    .then((list) => list.filter((a): a is Resolved => a !== null))
    .catch(() => {
      detected = null;
      return [];
    });
  return detected;
}

/** Installed apps we can open things in. Empty off macOS, where none of this
 *  addressing applies — the UI then renders no "Open in" control at all. */
export async function listExternalApps(): Promise<ExternalApp[]> {
  if (process.platform !== "darwin") return [];
  return (await detect()).map(({ id, label, kind, icon }) => ({
    id,
    label,
    kind,
    icon,
  }));
}

/**
 * Absolute path for a workspace-relative target: `relPath` null addresses the
 * workspace itself. Addressing goes through resolveWorkspaceCwd so the renderer
 * never has to hold (or send) absolute paths.
 */
export async function resolveTargetPath(
  encoded: string,
  relPath: string | null,
  subPath = "",
): Promise<string> {
  const cwd = await resolveWorkspaceCwd(encoded, subPath);
  return relPath ? join(cwd, relPath) : cwd;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Ids of the installed viewers that open this file; null when the OS didn't answer. */
async function confirmedViewers(path: string): Promise<string[] | null> {
  if (TYPESCRIPT_EXTENSIONS.has(extname(path).toLowerCase())) return [];
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return [];
  const claims = await claimingBundleIds(path, `${info.mtimeMs}:${info.size}`);
  if (!claims) return null;
  return (await detect())
    .filter((a) => a.kind === "viewer" && claims.includes(a.bundleId))
    .map((a) => a.id);
}

export async function viewersForPath(path: string): Promise<string[]> {
  if (process.platform !== "darwin") return [];
  return (await confirmedViewers(path)) ?? [];
}

export async function viewersForTarget(
  encoded: string,
  relPath: string,
  subPath = "",
): Promise<string[]> {
  return viewersForPath(await resolveTargetPath(encoded, relPath, subPath));
}

/**
 * Launch `target` in one app, with `root` as the project context an editor
 * should open around it.
 */
async function launch(
  appId: string,
  root: string,
  target: string,
  line: number | null = null,
): Promise<{ ok: boolean; error?: string }> {
  const found = (await detect()).find((a) => a.id === appId);
  if (!found) return { ok: false, error: "That app is no longer installed." };

  const dir = await isDirectory(target);
  if (dir && found.kind === "viewer") {
    return { ok: false, error: `${found.label} opens files, not folders.` };
  }
  if (found.kind === "viewer") {
    const viewers = await confirmedViewers(target);
    if (!viewers) {
      return {
        ok: false,
        error: `Couldn't check whether ${found.label} opens this file.`,
      };
    }
    if (!viewers.includes(found.id)) {
      return { ok: false, error: `${found.label} can't open this file.` };
    }
  }
  // A terminal opens a working directory, so a file target means its parent.
  const path = found.kind === "terminal" && !dir ? dirname(target) : target;

  // Hand the editor the workspace root AND the file, so it opens the repo with
  // that file focused instead of the file on its own — the rest of the tree
  // stays navigable. `open -b` can't express that: it passes a single path and
  // lets the app decide. Fall back to it when the bundle ships no launcher.
  if (found.cli) {
    const r = await run(
      found.cli.command,
      dir ? [target] : cliArgs(found.cli.style, root, target, line),
    );
    if (r.ok) return { ok: true };
  }

  // Revealing selects the file inside its folder; a folder is opened directly.
  const args =
    found.kind === "file-manager" && !dir
      ? ["-R", path]
      : ["-b", found.bundleId, path];

  const r = await run("/usr/bin/open", args);
  return r.ok
    ? { ok: true }
    : { ok: false, error: `Could not open ${found.label}.` };
}

export async function openInExternalApp(
  appId: string,
  encoded: string,
  relPath: string | null,
  subPath = "",
): Promise<{ ok: boolean; error?: string }> {
  const root = await resolveWorkspaceCwd(encoded, subPath);
  return launch(appId, root, relPath ? join(root, relPath) : root);
}

/**
 * Launch an absolute path — the exception to this module's rule that targets
 * are workspace-relative. A file the agent sent lives wherever it was written,
 * usually a scratchpad outside every project, and the transcript already holds
 * that path verbatim: there is nothing to resolve it against. The file's own
 * folder stands in as the editor's project root.
 */
export async function openPathInExternalApp(
  appId: string,
  path: string,
  line: number | null = null,
): Promise<{ ok: boolean; error?: string }> {
  if (!(await pathExists(path))) {
    return { ok: false, error: "That file is no longer there." };
  }
  return launch(appId, dirname(path), path, line);
}
