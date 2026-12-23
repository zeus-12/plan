import { existsSync, watch, type FSWatcher } from "fs";
import { dirname, relative, sep } from "path";

const DEBOUNCE_MS = 100;

/**
 * Reports when any file a page asked for changes, appears or disappears.
 * The worktree watcher can't: it skips git-ignored folders, where built HTML
 * (dist, coverage) usually lives.
 */
export class ServedFilesWatch {
  private readonly dirs = new Map<
    string,
    { watcher: FSWatcher; names: Set<string> }
  >();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly onChange: () => void) {}

  /** A missing file is watched through its nearest existing folder. */
  add(file: string): void {
    let dir = dirname(file);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    const name = relative(dir, file).split(sep)[0];

    const known = this.dirs.get(dir);
    if (known) {
      known.names.add(name);
      return;
    }
    const names = new Set([name]);
    try {
      const watcher = watch(dir, (_event, changed) => {
        if (changed === null || names.has(changed)) this.schedule();
      });
      watcher.on("error", () => this.schedule());
      this.dirs.set(dir, { watcher, names });
    } catch {
      this.schedule();
    }
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const { watcher } of this.dirs.values()) watcher.close();
    this.dirs.clear();
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onChange();
    }, DEBOUNCE_MS);
  }
}
