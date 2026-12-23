/** Where the MDX server answers with a page for one file. */
export const MDX_PAGE_PATH = "/__plan/mdx/";

export interface MdxWorkerOptions {
  root: string;
  cacheDir: string;
}

export type MdxWorkerMessage =
  | { ok: true; origin: string }
  | { ok: false; error: string };
