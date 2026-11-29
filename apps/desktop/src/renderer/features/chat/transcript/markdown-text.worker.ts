import { markdownText } from "@plan/shared/lib/text/markdown-text";

export interface MarkdownTextRequest {
  id: number;
  sources: string[];
}

export interface MarkdownTextReply {
  id: number;
  /** null where the parser threw. */
  texts: (string | null)[];
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<MarkdownTextRequest>) => void) | null;
  postMessage: (reply: MarkdownTextReply) => void;
};

function textOf(source: string): string | null {
  try {
    return markdownText(source);
  } catch (err) {
    console.error("markdown text failed:", err);
    return null;
  }
}

scope.onmessage = (e) => {
  scope.postMessage({ id: e.data.id, texts: e.data.sources.map(textOf) });
};
