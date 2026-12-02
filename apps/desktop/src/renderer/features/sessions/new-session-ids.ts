/** Chats minted in the UI this run, for "New chat" labels and composer autofocus. */
const NEW_SESSION_IDS = new Set<string>();

export function markNewSession(sessionId: string): void {
  NEW_SESSION_IDS.add(sessionId);
}

export function isNewSession(sessionId: string): boolean {
  return NEW_SESSION_IDS.has(sessionId);
}

export function forgetNewSession(sessionId: string): void {
  NEW_SESSION_IDS.delete(sessionId);
}
