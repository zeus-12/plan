import { createContext, useContext, useEffect, useState } from "react";
import type { ToolResult } from "./transcript-model";

// Resolves null when the transcript confirms that exact result is gone; rejects
// when it couldn't be read, which says nothing about whether it exists.
export type ReadToolOutput = (result: ToolResult) => Promise<string | null>;

export const ToolOutputContext = createContext<ReadToolOutput | null>(null);

// A result's output: undefined until read (or after a failed read, retried on
// the next `request`), null once the transcript confirms it gone.
export function useToolOutput(
  result: ToolResult | undefined,
  request: number,
): string | null | undefined {
  const read = useContext(ToolOutputContext);
  const [loaded, setLoaded] = useState<{
    digest: string;
    output: string | null;
  } | null>(null);
  const [failed, setFailed] = useState<{
    digest: string;
    request: number;
  } | null>(null);
  const pending =
    request > 0 &&
    !!result &&
    result.output === null &&
    !!read &&
    loaded?.digest !== result.digest &&
    !(failed?.digest === result.digest && failed.request === request);
  useEffect(() => {
    if (!pending || !result || !read) return;
    let cancelled = false;
    read(result).then(
      (output) => {
        if (!cancelled) setLoaded({ digest: result.digest, output });
      },
      () => {
        if (!cancelled) setFailed({ digest: result.digest, request });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pending, result, read, request]);
  if (!result) return undefined;
  if (result.output !== null) return result.output;
  if (loaded?.digest === result.digest) return loaded.output;
  return undefined;
}
