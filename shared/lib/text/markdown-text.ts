import { unified, type PluggableList } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import type { Nodes as HastNodes } from "hast";

// GFM strikes through `~one~` as well as `~~two~~`. Single tildes show up in
// ordinary prose (paths, ranges, approximations), so only the doubled form is
// treated as strikethrough here.
export const REMARK_PLUGINS: PluggableList = [
  [remarkGfm, { singleTilde: false }],
];

// react-markdown passes this remark-rehype option itself.
const processor = unified()
  .use(remarkParse)
  .use(REMARK_PLUGINS)
  .use(remarkRehype, { allowDangerousHtml: true });

// hast-util-to-jsx-runtime drops whitespace-only text directly inside these.
const TABLE_ELEMENTS = new Set(["table", "tbody", "thead", "tfoot", "tr"]);
const WHITESPACE = /^[ \t\n\f\r]*$/;

// What `textOf` reads off <Markdown content={source}>, without rendering it.
// Raw HTML renders as literal text, react-markdown's default.
export function markdownText(source: string): string {
  const tree = processor.runSync(processor.parse(source));
  let out = "";
  const walk = (node: HastNodes, inTable: boolean): void => {
    if (node.type === "text" || node.type === "raw") {
      if (!(inTable && WHITESPACE.test(node.value))) out += node.value;
      return;
    }
    if (node.type === "root") {
      for (const c of node.children) walk(c, false);
      return;
    }
    if (node.type === "element") {
      const table = TABLE_ELEMENTS.has(node.tagName);
      for (const c of node.children) walk(c, table);
    }
  };
  walk(tree, false);
  return out;
}
