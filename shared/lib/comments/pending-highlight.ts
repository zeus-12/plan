// The selection a comment is being written on, kept visible while the popover
// is open (its focus clears the native selection). Surfaces add a Range here;
// null without the CSS Highlight API (SSR, older engines).
// The ::highlight() rule is injected at runtime because Turbopack's CSS parser
// (web build) rejects that syntax in a stylesheet.
export const pendingHighlight =
  typeof Highlight !== "undefined" &&
  typeof CSS !== "undefined" &&
  "highlights" in CSS
    ? new Highlight()
    : null;

if (pendingHighlight) {
  CSS.highlights.set("pending-comment", pendingHighlight);
  const STYLE_ID = "pending-comment-highlight";
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
::highlight(pending-comment) {
  background-color: var(--selection-bg);
}
`;
    document.head.appendChild(style);
  }
}
