import type { ConversationMessage } from "@/common/shared-types";
import { isRealUserTurn } from "./message-kind";

/**
 * Every assistant turn's meta row (time + copy), keyed by the turn's LAST row so
 * it lands at the visual end of the reply even when the turn trails off into
 * tool calls. The value is the turn's last prose, which is what copy takes.
 * Turns with no prose get no entry.
 */
export function replyMetaByRow(
  items: ConversationMessage[],
  textOf: (m: ConversationMessage) => string,
): Map<number, string> {
  const out = new Map<number, string>();
  let end = -1;
  let text = "";
  for (let i = items.length - 1; i >= -1; i--) {
    if (i < 0 || isRealUserTurn(items[i])) {
      if (end >= 0 && text) out.set(end, text);
      end = -1;
      text = "";
      continue;
    }
    if (end < 0) end = i;
    if (!text) text = textOf(items[i]).trim();
  }
  return out;
}
