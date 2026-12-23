import { languageFromPath } from "@plan/shared/lib/syntax/highlight";

/** Markdown renders in Plan itself; HTML and MDX run as real pages. */
export type PreviewKind = "markdown" | "mdx" | "html";

export function previewKindOf(path: string): PreviewKind | null {
  const language = languageFromPath(path);
  return language === "markdown" || language === "mdx" || language === "html"
    ? language
    : null;
}
