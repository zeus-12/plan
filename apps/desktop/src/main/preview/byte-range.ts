export interface ByteRange {
  start: number;
  /** Inclusive, as in the HTTP header. */
  end: number;
}

/**
 * One `Range` header against a file of `size` bytes. Null means "send the whole
 * file" (absent, malformed or multi-range), which HTTP allows a server to do.
 */
export function parseByteRange(
  header: string | null,
  size: number,
): ByteRange | "unsatisfiable" | null {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const length = Math.min(Number(m[2]), size);
    if (length === 0) return "unsatisfiable";
    return { start: size - length, end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size) return "unsatisfiable";
  return start > end ? null : { start, end };
}
