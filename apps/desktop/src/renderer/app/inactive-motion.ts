const INACTIVE = "data-window-inactive";

export function installInactiveMotionPause(): void {
  const root = document.documentElement;
  const sync = (focused: boolean) =>
    root.toggleAttribute(INACTIVE, document.hidden || !focused);
  window.addEventListener("focus", () => sync(true));
  window.addEventListener("blur", () => sync(false));
  document.addEventListener("visibilitychange", () =>
    sync(document.hasFocus()),
  );
  sync(document.hasFocus());
}
