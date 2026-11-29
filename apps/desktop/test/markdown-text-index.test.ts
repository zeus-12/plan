import { afterEach, describe, expect, it, vi } from "vitest";
import { markdownText } from "@plan/shared/lib/text/markdown-text";

const created: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessageerror: ((e: unknown) => void) | null = null;
  terminated = false;
  constructor(readonly crash: boolean) {
    created.push(this);
  }
  postMessage(req: { id: number; sources: string[] }) {
    queueMicrotask(() => {
      if (this.crash) this.onerror?.(new Error("boom"));
      else
        this.onmessage?.({
          data: { id: req.id, texts: req.sources.map(markdownText) },
        });
    });
  }
  terminate() {
    this.terminated = true;
  }
}

async function freshIndex(crashFirst: boolean) {
  created.length = 0;
  vi.resetModules();
  vi.stubGlobal(
    "Worker",
    class extends FakeWorker {
      constructor() {
        super(crashFirst && created.length === 0);
      }
    },
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { markdownTextIndex } =
    await import("@/renderer/features/chat/transcript/markdown-text-index");
  return markdownTextIndex;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("markdown text index", () => {
  it("fails a crashed batch and keeps going on a new worker", async () => {
    const markdownTextIndex = await freshIndex(true);
    const index = markdownTextIndex("enc", "s1");
    const changed = vi.fn();
    index.subscribe(changed);
    index.want(new Set(["**a**"]), true);
    await settle();
    expect(index.failed("**a**")).toBe(true);
    expect(created[0].terminated).toBe(true);
    expect(changed).toHaveBeenCalled();

    index.want(new Set(["**a**", "_b_"]), true);
    await settle();
    expect(created).toHaveLength(2);
    expect(index.get("_b_")).toBe("b");
  });

  it("never evicts the queue of a chat that is still shown", async () => {
    const markdownTextIndex = await freshIndex(false);
    const shown = markdownTextIndex("enc", "shown");
    const release = shown.retain();
    // Over one batch each, so all but the first wait in the queue.
    const sources = ["a", "b", "c"].map((c) => c.repeat(70_000));
    shown.want(new Set(sources), true);
    for (let i = 0; i < 20; i++) markdownTextIndex("enc", `other-${i}`);
    for (let i = 0; i < 5; i++) await settle();
    for (const s of sources) expect(shown.get(s)).toBe(s);
    expect(markdownTextIndex("enc", "shown")).toBe(shown);
    release();
  });
});
