const IMAGE_EXTS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "svg",
  "apng",
]);

const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v"]);

const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "flac"]);

export type MediaKind = "image" | "video" | "audio";

/** Lower-cased extension of the last segment, or null when it has none. */
export function fileExtension(path: string): string | null {
  const dot = path.lastIndexOf(".");
  // The dot must live in the last segment — "dir.v2/README" has no extension.
  if (dot <= path.lastIndexOf("/")) return null;
  return path.slice(dot + 1).toLowerCase();
}

export function mediaKind(path: string): MediaKind | null {
  const ext = fileExtension(path);
  if (!ext) return null;
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  return null;
}

export function isImagePath(path: string): boolean {
  return mediaKind(path) === "image";
}
