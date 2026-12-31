import { describe, expect, it } from "vitest";
import {
  backgroundReport,
  colorSchemeReport,
} from "../src/main/terminal/appearance";

describe("terminal appearance reports", () => {
  it("reports the background as 16-bit channels", () => {
    expect(backgroundReport({ background: "#f3f1ec", dark: false })).toBe(
      "\x1b]11;rgb:f3f3/f1f1/ecec\x1b\\",
    );
  });

  it("reports dark as 1 and light as 2", () => {
    expect(colorSchemeReport({ background: "#101010", dark: true })).toBe(
      "\x1b[?997;1n",
    );
    expect(colorSchemeReport({ background: "#f3f1ec", dark: false })).toBe(
      "\x1b[?997;2n",
    );
  });
});
