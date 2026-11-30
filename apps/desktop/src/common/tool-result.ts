const IMAGE_RESULT_PREFIX = '[{"type":"image"';

// O(1): an image result is base64 blocks that routinely run to megabytes.
export function isImageResult(output: string): boolean {
  return output.startsWith(IMAGE_RESULT_PREFIX);
}

// Tools whose result a transcript row renders as content (not behind a fold or
// hover), so their output travels with the transcript instead of on demand.
export const INLINE_RESULT_TOOLS: ReadonlySet<string> = new Set([
  "AskUserQuestion",
]);
