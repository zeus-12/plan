import { createHash } from "crypto";
import { join } from "path";
import { app, utilityProcess, type UtilityProcess } from "electron";
import mdxWorkerPath from "./mdx-worker?modulePath";
import {
  MDX_PAGE_PATH,
  type MdxWorkerMessage,
  type MdxWorkerOptions,
} from "./mdx-protocol";

/** One Vite process per package, shared by the previews open in it. */
interface Server {
  process: UtilityProcess;
  origin: Promise<string>;
  users: Set<string>;
}

const servers = new Map<string, Server>();

// Vite's own process: it runs the project's code, and tools like Tailwind read
// the working directory to find the project.
function start(root: string, onExit: (users: string[]) => void): Server {
  const options: MdxWorkerOptions = {
    root,
    cacheDir: join(
      app.getPath("userData"),
      "mdx-preview",
      createHash("sha256").update(root).digest("hex").slice(0, 16),
    ),
  };
  const child = utilityProcess.fork(mdxWorkerPath, [JSON.stringify(options)], {
    cwd: root,
    serviceName: "Plan MDX Preview",
    env: { ...process.env, NODE_ENV: "development" },
  });
  const users = new Set<string>();
  const origin = new Promise<string>((resolve, reject) => {
    child.once("message", (m: MdxWorkerMessage) =>
      m.ok ? resolve(m.origin) : reject(new Error(m.error)),
    );
    child.once("exit", (code) => {
      if (servers.get(root)?.process === child) servers.delete(root);
      reject(new Error(`The MDX preview server exited (${code})`));
      onExit([...users]);
    });
  });
  return { process: child, origin, users };
}

export async function openMdxPage(
  id: string,
  page: { root: string; file: string; stylesheet: string | null },
  onExit: (id: string) => void,
): Promise<string> {
  let server = servers.get(page.root);
  if (!server) {
    server = start(page.root, (ids) => ids.forEach(onExit));
    servers.set(page.root, server);
  }
  server.users.add(id);
  const url = new URL(MDX_PAGE_PATH + id, await server.origin);
  url.searchParams.set("file", page.file);
  if (page.stylesheet) url.searchParams.set("css", page.stylesheet);
  return url.href;
}

export function closeMdxPage(id: string): void {
  for (const [root, server] of servers) {
    if (!server.users.delete(id) || server.users.size > 0) continue;
    servers.delete(root);
    server.process.kill();
  }
}
