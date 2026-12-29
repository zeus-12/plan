import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { Markdown } from "@plan/shared/components/markdown";

const render = (content: string): string =>
  renderToStaticMarkup(createElement(Markdown, { content }));
const cells = (html: string): string[] =>
  [...html.matchAll(/<t[hd]\b[^>]*>.*?<\/t[hd]>/g)].map(([c]) =>
    c.replace(/ (class|node)="[^"]*"/g, ""),
  );

describe("marked table cells", () => {
  it("right-aligns figures, keeps ids whole and marks the seams", () => {
    const html = render(
      "| ID | Time | Notes |\n|---|---|---|\n| `ses_8f2a` | 4.2 ms | fine |",
    );
    expect(cells(html)).toEqual([
      "<th>ID</th>",
      '<th data-end="" data-seam="right">Time</th>',
      '<th data-seam="left">Notes</th>',
      '<td data-whole=""><code>ses_8f2a</code></td>',
      '<td data-end="" data-seam="right" data-whole="">4.2 ms</td>',
      '<td data-seam="left">fine</td>',
    ]);
  });

  it("leaves an alignment the author chose alone", () => {
    const html = render("| A | B |\n|:--|--:|\n| 12 | word |");
    expect(cells(html)[0]).toBe('<th style="text-align:left">A</th>');
    expect(cells(html)[1]).toContain('data-end=""');
  });

  it("reads raw HTML as the text it renders as", () => {
    const html = render("| A |\n|---|\n| 1000<br>2000 |");
    expect(html).toContain("1000&lt;br&gt;2000");
    expect(html).not.toContain("data-whole");
  });

  it("marks a table with pictures, which the browser sizes", () => {
    const table = (cell: string) => render(`| A |\n|---|\n| ${cell} |`);
    expect(table("![x](https://example.com/x.png)")).toContain("data-media");
    expect(table("word")).not.toContain("data-media");
  });
});
