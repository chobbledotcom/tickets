/**
 * The site-pages "acquire ring": the one DB read that both the admin data
 * builders and the public nav share. Loads the nav-row projection and the item
 * edges together and folds them into the forest. This keeps the DB access out
 * of the pure {@link buildForest} core.
 */

import type { SitePageItem, SitePageNavRow } from "#types";
import { buildForest } from "./core.ts";
import { sitePages } from "./db.ts";
import { getAllPageItems } from "./items-db.ts";
import type { Forest } from "./types.ts";

/** Load the nav rows + item edges once and fold them into the page forest,
 * returning the forest plus the raw rows/items its callers still consume. */
export const loadPageForest = async (): Promise<{
  forest: Forest;
  navRows: SitePageNavRow[];
  items: SitePageItem[];
}> => {
  const [navRows, items] = await Promise.all([
    sitePages.getAll(),
    getAllPageItems(),
  ]);
  return { forest: buildForest(navRows, items), items, navRows };
};
