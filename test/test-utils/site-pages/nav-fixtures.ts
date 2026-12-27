/**
 * Plain fixtures for the public site-page navigation. The nav model is built
 * by the real core from these rows, so a test can feed a shaped tree in and
 * assert what gets rendered. Not itself a test file.
 */

import { sitePageItemTargets } from "#features/site-pages/target.ts";
import type { TargetKey } from "#features/site-pages/types.ts";
import type { SitePageItem, SitePageItemType, SitePageNavRow } from "#types";

/** The key the nav model knows one thing by. */
export const navKey = (type: SitePageItemType, id: number): TargetKey =>
  sitePageItemTargets.key(sitePageItemTargets.of(type)(id));

/** One page in the nav, named and slugged after its id. */
export const navPage = (id: number, sortOrder = 0): SitePageNavRow => ({
  hidden: false,
  id,
  name: `Page ${id}`,
  slug: `page-${id}`,
  sortOrder: sortOrder,
});

/** One "this page contains that thing" link. */
export const navEdge = (
  pageId: number,
  type: SitePageItem["itemType"],
  itemId: number,
  sortOrder = 0,
): SitePageItem => ({
  itemId: itemId,
  itemType: type,
  pageId: pageId,
  sortOrder: sortOrder,
});
