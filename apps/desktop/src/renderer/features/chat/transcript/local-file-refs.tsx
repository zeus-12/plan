import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { MarkdownHost } from "@plan/shared/components/markdown";
import { useTheme } from "@plan/shared/components/theme-provider";
import { basename } from "@plan/shared/lib/path";
import type { FileRefLocation } from "@/common/shared-types";
import { OpenPathMenu } from "@/renderer/features/external-apps/open-in-menu";
import { mediaKind } from "@/renderer/features/files/image-paths";
import {
  fileUrl,
  isLocalFileRef,
  locateFileRef,
  openFileRef,
  useFileRefHost,
  type FileRefHost,
} from "@/renderer/features/files/file-ref";

/** undefined while the disk check runs, null when no such file exists. */
function useLocatedRef(host: FileRefHost, ref: string) {
  const [loc, setLoc] = useState<FileRefLocation | null | undefined>();
  useEffect(() => {
    let live = true;
    setLoc(undefined);
    locateFileRef(host.encoded, ref)
      .then((r) => live && setLoc(r))
      .catch(() => live && setLoc(null));
    return () => {
      live = false;
    };
  }, [host.encoded, ref]);
  return loc;
}

function Skipped({ children }: { children: ReactNode }) {
  return (
    <span data-anno-skip="" data-find-skip="">
      {children}
    </span>
  );
}

function FileLink({
  host,
  loc,
  children,
}: {
  host: FileRefHost;
  loc: FileRefLocation;
  children: ReactNode;
}) {
  return (
    <>
      <a
        href="#"
        title={loc.absPath}
        onClick={(e) => {
          e.preventDefault();
          openFileRef(host, loc);
        }}
        className="text-[var(--accent)] underline underline-offset-2"
      >
        {children}
      </a>
      <Skipped>
        <span className="mx-1.5 inline-flex align-[-0.3em]">
          <OpenPathMenu path={loc.absPath} line={loc.line} compact />
        </span>
      </Skipped>
    </>
  );
}

function LocalLink({
  host,
  href,
  children,
}: {
  host: FileRefHost;
  href: string;
  children: ReactNode;
}) {
  const loc = useLocatedRef(host, href);
  if (!loc) return <>{children}</>;
  return (
    <FileLink host={host} loc={loc}>
      {children}
    </FileLink>
  );
}

function MediaElement({
  loc,
  alt,
  onError,
}: {
  loc: FileRefLocation;
  alt: string;
  onError: () => void;
}) {
  const { isDark } = useTheme();
  const src = fileUrl(loc.absPath);
  const kind = mediaKind(loc.absPath);
  if (kind === "video") {
    return (
      <video
        src={src}
        controls
        preload="metadata"
        onError={onError}
        className="block max-h-[480px] max-w-full bg-black"
      />
    );
  }
  if (kind === "audio") {
    return (
      <audio
        src={src}
        controls
        preload="metadata"
        onError={onError}
        style={{ colorScheme: isDark ? "dark" : "light" }}
        className="block h-10 w-[360px] max-w-full px-2 pt-2"
      />
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      onError={onError}
      className="block max-h-[480px] max-w-full"
    />
  );
}

function LocalMedia({
  host,
  src,
  alt,
}: {
  host: FileRefHost;
  src: string;
  alt: string;
}) {
  const loc = useLocatedRef(host, src);
  const [failed, setFailed] = useState(false);
  if (loc === undefined) return null;
  if (loc === null || failed) {
    return (
      <Skipped>
        <span className="text-[var(--text-tertiary)]">
          {loc === null ? "Not found: " : "Can't display: "}
          {src}
        </span>
      </Skipped>
    );
  }
  if (!mediaKind(loc.absPath)) {
    return (
      <FileLink host={host} loc={loc}>
        <Skipped>{alt || loc.absPath}</Skipped>
      </FileLink>
    );
  }
  return (
    <span className="my-5 block w-fit max-w-full overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]">
      <MediaElement loc={loc} alt={alt} onError={() => setFailed(true)} />
      <Skipped>
        <span className="flex items-center justify-between gap-3 border-t border-[var(--border)] py-1.5 pl-3 pr-1.5">
          <span
            title={loc.absPath}
            className="min-w-0 truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--text-tertiary)]"
          >
            {basename(loc.absPath)}
          </span>
          <OpenPathMenu path={loc.absPath} compact />
        </span>
      </Skipped>
    </span>
  );
}

/**
 * Serves the local files Claude names by absolute path: `![alt](/abs/x.png)`
 * embeds the image, video or audio with an Open button under it, and
 * `[name](/abs/x.ts:42)` opens the file viewer at that line with an Open
 * button beside it. A path that names no file renders as written.
 */
export function useLocalFilesMarkdownHost(): MarkdownHost | null {
  const host = useFileRefHost();
  return useMemo(
    () =>
      host && {
        renderImage: (src, alt) =>
          isLocalFileRef(src) ? (
            <LocalMedia host={host} src={src} alt={alt} />
          ) : undefined,
        renderLink: (href, children) =>
          isLocalFileRef(href) ? (
            <LocalLink host={host} href={href}>
              {children}
            </LocalLink>
          ) : undefined,
      },
    [host],
  );
}
