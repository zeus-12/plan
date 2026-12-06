import { createHash } from "crypto";
import { readFileSync } from "fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "fs/promises";
import { join } from "path";
import { deserialize, serialize } from "v8";
import { PLAN_DIR } from "@/main/store/plan-config";
import type { Compaction, ConversationMessage } from "@/common/shared-types";

const DIR = join(PLAN_DIR, "cache", "transcripts");
export const MIN_SNAPSHOT_BYTES = 1024 * 1024;
const MAX_SNAPSHOTS = 40;

// Snapshots hold parser output, so only the exact build that wrote one may read
// it. Hashed by content: file mtimes inside app.asar aren't real.
let buildId: string | null = null;
function build(): string {
  buildId ??= (() => {
    try {
      return createHash("sha1").update(readFileSync(__filename)).digest("hex");
    } catch {
      return "unknown";
    }
  })();
  return buildId;
}

export interface TranscriptSnapshot {
  build: string;
  filePath: string;
  bytesSeen: number;
  tail: Uint8Array;
  fields: {
    sessionId: string;
    cwd: string | null;
    gitBranch: string | null;
    title: string | null;
    startedAt: string | null;
    updatedAt: string | null;
  };
  messages: ConversationMessage[];
  owner: Map<string, string>;
  compactions: Map<string, Compaction>;
}

// A chat's cache files share an id, sha1(source path): `<id>.bin` (parsed
// transcript), `<id>.find` (find text) and `<id>.src` naming the source path.
function idFor(filePath: string): string {
  return createHash("sha1").update(filePath).digest("hex");
}

const CACHE_EXTS = [".bin", ".find"] as const;
type CacheExt = (typeof CACHE_EXTS)[number];
const cachePath = (id: string, ext: CacheExt) => join(DIR, `${id}${ext}`);
const srcPath = (id: string) => join(DIR, `${id}.src`);

export async function loadSnapshot(
  filePath: string,
): Promise<Omit<TranscriptSnapshot, "build" | "filePath"> | null> {
  let raw: Buffer;
  try {
    raw = await readFile(cachePath(idFor(filePath), ".bin"));
  } catch {
    return null;
  }
  try {
    const snap = deserialize(raw) as TranscriptSnapshot;
    if (snap.build !== build() || snap.filePath !== filePath) return null;
    return snap;
  } catch {
    return null;
  }
}

const queues = new Map<string, { source: string; done: Promise<void> }>();

// `source` null: an op that doesn't know the path keeps the queued one, which
// deleteSnapshots matches against.
function enqueue(
  id: string,
  source: string | null,
  op: () => Promise<void>,
): Promise<void> {
  const prev = queues.get(id);
  const done = (prev?.done ?? Promise.resolve()).then(op);
  queues.set(id, { source: source ?? prev?.source ?? "", done });
  void done.finally(() => {
    if (queues.get(id)?.done === done) queues.delete(id);
  });
  return done;
}

// Serializes before returning: the fold keeps growing after this call.
export function saveSnapshot(
  snap: Omit<TranscriptSnapshot, "build">,
): Promise<void> {
  const data = serialize({ ...snap, build: build() });
  const id = idFor(snap.filePath);
  const done = enqueue(id, snap.filePath, () =>
    write(id, snap.filePath, ".bin", data),
  );
  void done.then(() => prune(".bin"));
  return done;
}

interface FindTextFile {
  version: string;
  filePath: string;
  entries: [string, string][];
}

// Every drop gets a sequence number. A find-text save names the sequence it
// loaded at, so one that started before its chat was dropped can't recreate it.
let dropSeq = 0;
const drops: { seq: number; match: (source: string) => boolean }[] = [];

export async function loadFindText(
  filePath: string,
  version: string,
): Promise<{ seq: number; entries: [string, string][] | null }> {
  const seq = dropSeq;
  try {
    const file = deserialize(
      await readFile(cachePath(idFor(filePath), ".find")),
    ) as FindTextFile;
    const valid = file.version === version && file.filePath === filePath;
    return { seq, entries: valid ? file.entries : null };
  } catch {
    return { seq, entries: null };
  }
}

/** False when the chat was dropped since `seq`: nothing is written. */
export async function saveFindText(
  filePath: string,
  version: string,
  seq: number,
  entries: [string, string][],
): Promise<boolean> {
  const dropped = () => drops.some((d) => d.seq > seq && d.match(filePath));
  if (dropped()) return false;
  const data = serialize({ version, filePath, entries } satisfies FindTextFile);
  const id = idFor(filePath);
  let saved = false;
  await enqueue(id, filePath, async () => {
    if (dropped()) return;
    await write(id, filePath, ".find", data);
    saved = true;
  });
  if (saved) void prune(".find");
  return saved;
}

async function replace(target: string, data: string | Buffer): Promise<void> {
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

async function write(
  id: string,
  source: string,
  ext: CacheExt,
  data: Buffer,
): Promise<void> {
  try {
    await mkdir(DIR, { recursive: true });
    await replace(srcPath(id), source);
    await replace(cachePath(id, ext), data);
  } catch (err) {
    console.warn("transcript cache write failed:", err);
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

// Only ever run inside the id's queue.
async function removeExt(id: string, ext: CacheExt): Promise<void> {
  await rm(cachePath(id, ext), { force: true }).catch(() => undefined);
  for (const e of CACHE_EXTS) if (await exists(cachePath(id, e))) return;
  await rm(srcPath(id), { force: true }).catch(() => undefined);
}

async function remove(id: string): Promise<void> {
  for (const p of [srcPath(id), ...CACHE_EXTS.map((e) => cachePath(id, e))])
    await rm(p, { force: true }).catch(() => undefined);
}

async function readSource(id: string): Promise<string | null> {
  try {
    const source = await readFile(srcPath(id), "utf8");
    return idFor(source) === id ? source : null;
  } catch {
    return null;
  }
}

async function listDir(): Promise<string[]> {
  try {
    return await readdir(DIR);
  } catch {
    return [];
  }
}

const idOf = (name: string): string | null => {
  for (const ext of [".src", ...CACHE_EXTS])
    if (name.endsWith(ext)) return name.slice(0, -ext.length);
  return null;
};

function cacheIds(names: string[]): Set<string> {
  const ids = new Set<string>();
  for (const n of names) {
    const id = idOf(n);
    if (id) ids.add(id);
  }
  return ids;
}

/** Deletes every chat cache, saved or still queued, whose source path matches. */
export async function deleteSnapshots(
  match: (source: string) => boolean,
): Promise<void> {
  drops.push({ seq: ++dropSeq, match });
  const onDisk = await Promise.all(
    [...cacheIds(await listDir())].map(async (id) => ({
      id,
      source: await readSource(id),
    })),
  );
  const doomed = new Map<string, string>();
  for (const { id, source } of onDisk)
    if (source !== null && match(source)) doomed.set(id, source);
  for (const [id, { source }] of queues)
    if (match(source)) doomed.set(id, source);
  await Promise.all(
    [...doomed].map(([id, source]) => enqueue(id, source, () => remove(id))),
  );
}

async function sourceGone(source: string): Promise<boolean> {
  try {
    await stat(source);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** Removes caches whose source transcript no longer exists, plus debris: cache
 *  files without a valid .src, a .src alone, a dead process's tmp. */
export async function sweepSnapshots(): Promise<void> {
  const names = await listDir();
  const ownTmp = `.${process.pid}.tmp`;
  await Promise.all([
    ...names
      .filter((n) => n.endsWith(".tmp") && !n.endsWith(ownTmp))
      .map((n) => rm(join(DIR, n), { force: true }).catch(() => undefined)),
    ...[...cacheIds(names)].map((id) =>
      enqueue(id, null, async () => {
        const source = await readSource(id);
        let cached = false;
        for (const e of CACHE_EXTS)
          if (await exists(cachePath(id, e))) cached = true;
        if (source !== null && cached && !(await sourceGone(source))) return;
        await remove(id);
      }),
    ),
  ]);
}

// Each kind keeps its own newest MAX_SNAPSHOTS, so many small chats' find text
// never evicts a big chat's snapshot.
async function prune(ext: CacheExt): Promise<void> {
  const names = (await listDir()).filter((n) => n.endsWith(ext));
  if (names.length <= MAX_SNAPSHOTS) return;
  const aged = await Promise.all(
    names.map(async (n) => {
      const id = n.slice(0, -ext.length);
      try {
        return { id, t: (await stat(cachePath(id, ext))).mtimeMs };
      } catch {
        return { id, t: -1 };
      }
    }),
  );
  aged.sort((a, b) => a.t - b.t);
  await Promise.all(
    aged.slice(0, aged.length - MAX_SNAPSHOTS).map(({ id, t }) =>
      enqueue(id, null, async () => {
        try {
          if ((await stat(cachePath(id, ext))).mtimeMs !== t) return;
        } catch {
          return;
        }
        await removeExt(id, ext);
      }),
    ),
  );
}
