import type { Element, ElementContent, Nodes, Root } from "hast";
import { cellKind, isNumeric } from "./table-layout";

const isElement = (node: Nodes): node is Element => node.type === "element";
const childrenNamed = (node: Element, ...names: string[]): Element[] =>
  node.children.filter(isElement).filter((c) => names.includes(c.tagName));

const textOf = (node: ElementContent): string =>
  // Raw HTML such as <br> renders as the text it is.
  node.type === "text" || node.type === "raw"
    ? node.value
    : isElement(node)
      ? node.children.map(textOf).join("")
      : "";

const MEDIA = new Set(["img", "video", "audio"]);
const hasMedia = (node: ElementContent): boolean =>
  isElement(node) && (MEDIA.has(node.tagName) || node.children.some(hasMedia));

/**
 * Marks what a table's stylesheet needs to know about its cells: `data-end` on
 * right-aligned columns, `data-whole` on numbers and ids, which never wrap, and
 * `data-seam` where a right-aligned column meets a left-aligned one. Done while
 * parsing, since marking cells already in the page would restyle all of them.
 */
function markTable(table: Element): void {
  // Media has no size until it loads, so the browser lays those tables out.
  if (hasMedia(table)) table.properties.dataMedia = "";
  const [head = [], ...body] = childrenNamed(table, "thead", "tbody")
    .flatMap((section) => childrenNamed(section, "tr"))
    .map((row) => childrenNamed(row, "th", "td"));
  const kinds = body.map((cells) =>
    cells.map((cell) => cellKind({ text: textOf(cell), code: false })),
  );
  const end = head.map(({ properties: { align } }, j) =>
    align
      ? align === "right"
      : isNumeric(kinds.map((row) => row[j] ?? "empty")),
  );
  for (const cells of [head, ...body])
    cells.forEach(({ properties }, j) => {
      if (end[j]) properties.dataEnd = "";
      if (end[j] && end[j + 1] === false) properties.dataSeam = "right";
      if (!end[j] && end[j - 1]) properties.dataSeam = "left";
    });
  body.forEach((cells, i) =>
    cells.forEach(({ properties }, j) => {
      const kind = kinds[i][j];
      if (kind === "number" || kind === "token") properties.dataWhole = "";
    }),
  );
}

export function rehypeTableCells() {
  const walk = (node: Root | ElementContent): void => {
    if (node.type !== "root" && !isElement(node)) return;
    if (isElement(node) && node.tagName === "table") markTable(node);
    else for (const child of node.children) walk(child as ElementContent);
  };
  return walk;
}
