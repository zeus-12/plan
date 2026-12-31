import type { TerminalAppearance } from "@/common/shared-types";

/** Reply to an OSC 11 background-colour query. */
export function backgroundReport({ background }: TerminalAppearance): string {
  const rgb = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(background);
  if (!rgb) throw new Error(`Theme background is not #rrggbb: ${background}`);
  const channels = rgb.slice(1).map((hex) => hex + hex);
  return `\x1b]11;rgb:${channels.join("/")}\x1b\\`;
}

/** Light/dark notification for programs that enabled DEC mode 2031. */
export function colorSchemeReport({ dark }: TerminalAppearance): string {
  return `\x1b[?997;${dark ? 1 : 2}n`;
}
