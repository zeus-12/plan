import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ImageLightbox } from "@/renderer/components/image-lightbox";
import type { MarkdownHost } from "@plan/shared/components/markdown";
import { useTheme } from "@plan/shared/components/theme-provider";
import { basename } from "@plan/shared/lib/path";
import { cn, sameJson } from "@plan/shared/lib/utils";
import type { FileRefLocation } from "@/common/shared-types";
import { OpenPathMenu } from "@/renderer/features/external-apps/open-in-menu";
import { createExternalValues } from "@/renderer/lib/external-value";
import { mediaKind } from "@/renderer/features/files/image-paths";
import {
  fileUrl,
  isLocalFileRef,
  locateFileRef,
  openFileRef,
  planOpener,
  useFileRefHost,
  type FileRefHost,
} from "@/renderer/features/files/file-ref";
import { fittedBox, useMediaSize, type MediaSize } from "./media-size";

interface ImageGallery {
  register: (img: HTMLImageElement) => () => void;
  open: (img: HTMLImageElement) => void;
}

const ImageGalleryContext = createContext<ImageGallery | null>(null);

const inDocumentOrder = (a: Node, b: Node) =>
  a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;

/** Embedded images shown inside it open in one lightbox, ←/→ stepping through them in reading order. */
export function ImageGalleryScope({ children }: { children: ReactNode }) {
  const images = useRef(new Set<HTMLImageElement>());
  const [view, setView] = useState<{ srcs: string[]; index: number } | null>(
    null,
  );
  const gallery = useMemo<ImageGallery>(
    () => ({
      register: (img) => {
        images.current.add(img);
        return () => images.current.delete(img);
      },
      open: (img) => {
        const ordered = [...images.current].sort(inDocumentOrder);
        setView({
          srcs: ordered.map((i) => i.src),
          index: ordered.indexOf(img),
        });
      },
    }),
    [],
  );
  return (
    <ImageGalleryContext.Provider value={gallery}>
      {children}
      {view && (
        <ImageLightbox
          srcs={view.srcs}
          index={view.index}
          onClose={() => setView(null)}
        />
      )}
    </ImageGalleryContext.Provider>
  );
}

const MEDIA_MAX = { height: 480 };
const MEDIA_BOX = "block max-h-[480px] max-w-full object-contain";

function GalleryImage({
  src,
  alt,
  size,
  onSize,
  onError,
}: {
  src: string;
  alt: string;
  size: MediaSize | undefined;
  onSize: (width: number, height: number) => void;
  onError: () => void;
}) {
  const gallery = useContext(ImageGalleryContext);
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (gallery && ref.current) return gallery.register(ref.current);
  }, [gallery]);
  return (
    <img
      ref={ref}
      src={src}
      alt={alt}
      decoding="async"
      onLoad={(e) =>
        onSize(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
      }
      onError={onError}
      onClick={
        gallery ? () => ref.current && gallery.open(ref.current) : undefined
      }
      style={fittedBox(size, MEDIA_MAX)}
      className={cn(MEDIA_BOX, gallery && "cursor-zoom-in")}
    />
  );
}

const located = createExternalValues<FileRefLocation | null>();
const locateAsks = new Map<string, number>();

/** undefined until the disk has answered, null when no such file exists. The last answer shows at once and is checked again. */
export function useLocatedRef(host: FileRefHost, ref: string) {
  const key = `${host.encoded}\n${ref}`;
  useEffect(() => {
    const ask = (locateAsks.get(key) ?? 0) + 1;
    locateAsks.set(key, ask);
    const newest = () => locateAsks.get(key) === ask;
    locateFileRef(host.encoded, ref).then(
      (loc) => {
        if (!newest()) return;
        if (located.has(key) && sameJson(located.get(key), loc)) return;
        located.set(key, loc);
      },
      () => {
        if (newest() && !located.has(key)) located.set(key, null);
      },
    );
  }, [host.encoded, ref, key]);
  return located.useValue(key);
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
          <OpenPathMenu
            path={loc.absPath}
            line={loc.line}
            compact
            onOpenInPlan={planOpener(host, loc)}
          />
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
  const [size, onSize] = useMediaSize(src);
  const kind = mediaKind(loc.absPath);
  if (kind === "video") {
    return (
      <video
        src={src}
        controls
        preload="metadata"
        onLoadedMetadata={(e) =>
          onSize(e.currentTarget.videoWidth, e.currentTarget.videoHeight)
        }
        onError={onError}
        style={fittedBox(size, MEDIA_MAX)}
        className={cn(MEDIA_BOX, "bg-black")}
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
    <GalleryImage
      src={src}
      alt={alt}
      size={size}
      onSize={onSize}
      onError={onError}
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
          <OpenPathMenu
            path={loc.absPath}
            compact
            onOpenInPlan={planOpener(host, loc)}
          />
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
