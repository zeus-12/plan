/** A disclosure toggle that no-ops while text is being drag-selected across it —
 *  the mouseup that ends a selection gesture also fires `click`, and expanding a
 *  block mid-selection is never what the user meant. */
export function toggleUnlessSelecting(toggle: () => void): () => void {
  return () => {
    if (window.getSelection()?.isCollapsed === false) return;
    toggle();
  };
}
