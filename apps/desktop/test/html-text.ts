const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

const LEADING_NEWLINE = new Set(["pre", "textarea", "listing"]);

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (_, e: string) => {
    if (e[0] === "#") {
      const code =
        e[1] === "x" || e[1] === "X"
          ? parseInt(e.slice(2), 16)
          : parseInt(e.slice(1), 10);
      return String.fromCodePoint(code);
    }
    const v = NAMED[e];
    if (v === undefined) throw new Error(`unknown entity &${e};`);
    return v;
  });
}

// `textOf` over server-rendered markup, as a browser would parse it.
export function markupText(html: string, skipAttr: string): string {
  let out = "";
  let skipDepth = 0;
  const stack: boolean[] = [];
  const tag =
    /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:="[^"]*")?)*)\s*(\/?)>/g;
  let last = 0;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    if (skipDepth === 0) out += decode(html.slice(last, m.index));
    last = tag.lastIndex;
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      if (stack.pop()) skipDepth--;
      continue;
    }
    const name = m[2].toLowerCase();
    const skip = new RegExp(`\\s${skipAttr}(=|\\s|$)`).test(m[3]);
    if (VOID.has(name) || m[4] === "/") continue;
    stack.push(skip);
    if (skip) skipDepth++;
    // The HTML parser drops a newline right after these start tags, so React
    // writes an extra one when the content begins with "\n".
    if (LEADING_NEWLINE.has(name) && html[last] === "\n") last++;
  }
  if (stack.length) throw new Error("unbalanced markup");
  if (skipDepth === 0) out += decode(html.slice(last));
  return out;
}
