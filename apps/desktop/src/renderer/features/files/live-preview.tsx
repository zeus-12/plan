import { useEffect, useRef, useState } from "react";
import { TextShimmer } from "@plan/shared/components/ui/text-shimmer";
import type { PreviewOpenResult } from "@/common/shared-types";

const SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads";

/** An HTML or MDX file running as a real page, with whatever it failed to load. */
export function LivePreview({
  encoded,
  path,
  active,
}: {
  encoded: string;
  path: string;
  /** False in a background tab. */
  active: boolean;
}) {
  // Tabs restored in preview mode don't run their pages until looked at.
  const [started, setStarted] = useState(active);
  if (active && !started) setStarted(true);

  const [target, setTarget] = useState<PreviewOpenResult | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const frameRef = useRef<HTMLIFrameElement>(null);

  const show = (next: PreviewOpenResult) => {
    setTarget(next);
    setSrc(next.ok ? next.url : null);
  };

  useEffect(() => {
    if (!started) return;
    let cancelled = false;
    setTarget(null);
    setSrc(null);
    setIssues([]);
    const opened = window.electronAPI.openPreview(encoded, path);
    void opened.then((next) => {
      if (!cancelled) show(next);
    });
    return () => {
      cancelled = true;
      void opened.then((r) => {
        if (r.ok) window.electronAPI.closePreview(r.id);
      });
    };
  }, [started, encoded, path]);

  const id = target?.ok ? target.id : null;
  useEffect(() => {
    if (!id) return;
    return window.electronAPI.onPreviewEvent((e) => {
      if (e.kind === "key") {
        if (document.activeElement !== frameRef.current) return;
        const { kind: _, type, ...init } = e;
        window.dispatchEvent(
          new KeyboardEvent(type, { ...init, bubbles: true, cancelable: true }),
        );
        return;
      }
      if (e.id !== id) return;
      if (e.kind === "start") setIssues([]);
      else if (e.kind === "navigate") setSrc(e.url);
      else
        setIssues((prev) =>
          prev.includes(e.message) ? prev : [...prev, e.message],
        );
    });
  }, [id]);

  if (!target)
    return (
      <Message>
        <TextShimmer duration={2.4}>Starting preview…</TextShimmer>
      </Message>
    );
  if (!target.ok) return <Message>{target.error}</Message>;

  const { mdx } = target;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {mdx && (
        <label className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[12px] text-[var(--text-tertiary)]">
          Stylesheet
          <select
            value={mdx.stylesheet ?? ""}
            onChange={(e) =>
              void window.electronAPI
                .setPreviewStylesheet(encoded, path, e.target.value || null)
                .then(show)
            }
            title="Global CSS the page normally gets from your app, such as Tailwind's entry file"
            className="h-6 min-w-0 max-w-[50%] rounded-md border border-[var(--border)] bg-[var(--bg)] px-1.5 text-[var(--text-secondary)]"
          >
            <option value="">None</option>
            {[...new Set([mdx.stylesheet ?? [], mdx.stylesheets].flat())].map(
              (file) => (
                <option key={file} value={file}>
                  {file}
                </option>
              ),
            )}
          </select>
        </label>
      )}
      <iframe
        ref={frameRef}
        src={src ?? undefined}
        title={`Preview of ${path}`}
        sandbox={SANDBOX}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
      {issues.length > 0 && (
        <ul
          data-preview-issues
          className="max-h-32 shrink-0 select-text overflow-auto border-t border-[var(--border)] px-3 py-2 font-[family-name:var(--font-mono)] text-[12px] leading-[18px] text-[var(--text-secondary)]"
        >
          {issues.map((message) => (
            <li key={message} className="whitespace-pre-wrap break-words">
              {message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 select-text items-center justify-center whitespace-pre-wrap px-8 text-center text-[13px] text-[var(--text-tertiary)]">
      {children}
    </div>
  );
}
