import { createHash } from "crypto";
import { readFileSync } from "fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from "fs/promises";
import { join } from "path";
import { deserialize, serialize } from "v8";
import { PLAN_DIR } from "@/main/store/plan-config";
import type { ConversationMessage } from "@/common/shared-types";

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
}

function pathFor(filePath: string): string {
  const id = createHash("sha1").update(filePath).digest("hex");
  return join(DIR, `${id}.bin`);
}

export async function loadSnapshot(
  filePath: string,
): Promise<Omit<TranscriptSnapshot, "build" | "filePath"> | null> {
  let raw: Buffer;
  try {
    raw = await readFile(pathFor(filePath));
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

const writes = new Map<string, Promise<void>>();

// Serializes before returning: the fold keeps growing after this call.
export function saveSnapshot(
  snap: Omit<TranscriptSnapshot, "build">,
): Promise<void> {
  const data = serialize({ ...snap, build: build() });
  const target = pathFor(snap.filePath);
  const prev = writes.get(target) ?? Promise.resolve();
  const next = prev.then(() => write(target, data));
  writes.set(target, next);
  void next.finally(() => {
    if (writes.get(target) === next) writes.delete(target);
  });
  return next;
}

async function write(target: string, data: Buffer): Promise<void> {
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    await mkdir(DIR, { recursive: true });
    await writeFile(tmp, data);
    await rename(tmp, target);
    await prune();
  } catch (err) {
    console.warn("transcript snapshot write failed:", err);
    await unlink(tmp).catch(() => undefined);
  }
}

async function prune(): Promise<void> {
  const names = (await readdir(DIR)).filter((n) => n.endsWith(".bin"));
  if (names.length <= MAX_SNAPSHOTS) return;
  const aged = await Promise.all(
    names.map(async (n) => {
      const p = join(DIR, n);
      try {
        return { p, t: (await stat(p)).mtimeMs };
      } catch {
        return { p, t: 0 };
      }
    }),
  );
  aged.sort((a, b) => a.t - b.t);
  for (const { p } of aged.slice(0, aged.length - MAX_SNAPSHOTS)) {
    await unlink(p).catch(() => undefined);
  }
}
