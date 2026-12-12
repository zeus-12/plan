#!/usr/bin/env -S npx tsx
/**
 * End-to-end run for the semantic diff engine's process isolation.
 *
 *   pnpm -C skills/control-plan exec tsx semantic-test.ts [--keep]
 *
 * tree-sitter-swift's wasm runs V8 out of memory, which aborts whichever process
 * is compiling it, so swift is left unanalysed and the app has to stay up.
 * Builds its own HOME.
 */

import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { connect, sleep, type Session } from "./src/cdp.ts";
import { launch, stop } from "./src/app.ts";
import { workspace, writeProjects } from "./src/fixture.ts";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const PORT = 9347;
const DIR = "/tmp/plan-semantic-fixture";
const keep = process.argv.includes("--keep");

const sweep = () =>
  new Promise<void>((r) => {
    execFile("pkill", ["-f", `remote-debugging-port=${PORT}`], () => r());
  });

let failures = 0;
function check(name: string, pass: boolean, detail: unknown = "") {
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`,
  );
}

const tsSource = (rev: number) =>
  Array.from(
    { length: 60 },
    (_, k) =>
      `export function block${k}(input: number) {\n  return input + ${k + rev};\n}\n`,
  ).join("\n");

const swiftSource = (rev: number) =>
  Array.from(
    { length: 200 },
    (_, k) =>
      `final class Block${k} {\n  let value: Int = ${k + rev}\n  func run(_ input: Int) -> Int {\n    guard input > 0 else { return value }\n    return input + value\n  }\n}\n`,
  ).join("\n");

async function fixture() {
  const ws = await workspace(DIR);
  const git = (...args: string[]) =>
    exec("git", ["-C", ws.cwd, ...args], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.com",
        GIT_COMMITTER_NAME: "fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.com",
      },
    });
  await git("init", "-q", "-b", "main");
  await writeFile(join(ws.cwd, "app.ts"), tsSource(0));
  await writeFile(join(ws.cwd, "other.ts"), tsSource(0));
  await writeFile(join(ws.cwd, "App.swift"), swiftSource(0));
  await git("add", "-A");
  await git("commit", "-q", "-m", "fixture base");
  await writeFile(join(ws.cwd, "app.ts"), tsSource(1));
  await writeFile(join(ws.cwd, "other.ts"), tsSource(2));
  await writeFile(join(ws.cwd, "App.swift"), swiftSource(1));
  await writeProjects(ws);
  return ws;
}

async function connectWhenReady(): Promise<Session> {
  for (let i = 0; i < 60; i++) {
    const cdp = await connect(PORT).catch(() => null);
    if (cdp) return cdp;
    await sleep(1000);
  }
  throw new Error("no Plan window appeared on CDP");
}

interface Outcome {
  language?: string | null;
  operations?: number;
  error?: string;
}

const semanticDiff = (cdp: Session, encoded: string, path: string) =>
  cdp.evaluate<Outcome>(`window.electronAPI
    .getSemanticDiff(${JSON.stringify(encoded)}, ${JSON.stringify(path)}, "unstaged", "", true)
    .then(
      (r) => ({ language: r.language, operations: r.operations.length }),
      (e) => ({ error: String(e && e.message || e) }),
    )`);

async function main() {
  const ws = await fixture();
  await stop(PORT).catch(() => undefined);
  await sweep();
  console.log("launching…");
  await launch({
    port: PORT,
    repo: REPO,
    mode: "dev",
    home: ws.home,
    userDataDir: join(DIR, "user-data"),
  });
  const cdp = await connectWhenReady();
  try {
    const before = await semanticDiff(cdp, ws.encoded, "app.ts");
    check(
      "typescript file gets a report",
      before.language === "typescript" && (before.operations ?? 0) > 0,
      before,
    );

    const swift = await semanticDiff(cdp, ws.encoded, "App.swift");
    check(
      "swift file is reported as an unsupported language",
      swift.language === null && swift.operations === 0,
      swift,
    );

    // The V8 abort landed a few seconds after the swift report was sent.
    await sleep(10_000);
    const alive = await connect(PORT)
      .then((c) => c.evaluate<number>("1 + 1").finally(() => c.close()))
      .catch(() => null);
    check("the app is still running", alive === 2, alive);

    const after =
      alive === 2
        ? await semanticDiff(cdp, ws.encoded, "other.ts")
        : { error: "app gone" };
    check(
      "a typescript file still gets a report afterwards",
      after.language === "typescript" && (after.operations ?? 0) > 0,
      after,
    );
  } finally {
    cdp.close();
    if (!keep) {
      await stop(PORT).catch(() => undefined);
      await sweep();
    }
  }
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  if (!keep) {
    await stop(PORT).catch(() => undefined);
    await sweep();
  }
  process.exit(1);
});
