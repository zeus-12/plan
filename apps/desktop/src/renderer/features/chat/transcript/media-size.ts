import type { CSSProperties } from "react";
import { createExternalValues } from "@/renderer/lib/external-value";
import { fileExtension } from "@/renderer/features/files/image-paths";

export interface MediaSize {
  width: number;
  height: number;
}

const sizes = createExternalValues<MediaSize>();

// Outlives the element: a row the transcript window renders again lays out at
// full height before its media reloads. Every load reports again.
export function useMediaSize(src: string) {
  // A data: URL would be kept whole as a key; an SVG's natural size may not be its layout size.
  const measurable = src.startsWith("file:") && fileExtension(src) !== "svg";
  const record = (width: number, height: number) => {
    if (!measurable || !width || !height) return;
    const known = sizes.get(src);
    if (known?.width === width && known.height === height) return;
    sizes.set(src, { width, height });
  };
  return [sizes.useValue(src), record] as const;
}

// The box max-width/max-height give the loaded element, so it has it before loading.
export function fittedBox(
  size: MediaSize | undefined,
  max: { width?: number; height: number },
): CSSProperties | undefined {
  if (!size) return undefined;
  return {
    width: Math.min(
      size.width,
      max.width ?? Infinity,
      (max.height * size.width) / size.height,
    ),
    height: "auto",
    aspectRatio: `${size.width} / ${size.height}`,
  };
}
