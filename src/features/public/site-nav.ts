/**
 * Liveness uses the same gates the rest of the public site does, so the nav
 * never renders a link that 404s or dead-ends. A listing is live iff it is
 * active, not a renewal tier, and not a parent projected sold out. It must also
 * have its OWN standalone booking page. A group is live iff `/ticket/<group>`
 * serves.
 *
 * HIDDEN governs the public index, not bookability, so a hidden but bookable
 * item keeps its link. Page targets are always live.
 */

import { getAllCategories } from "#db/categories.ts";
import { fillTogether } from "#db/fill-together.ts";
import { groups } from "#db/groups.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { hasNewsPosts, newsExistenceRead } from "#db/news-posts.ts";
import { hasReviews, reviewsExistenceRead } from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allPageItemsRead } from "#db/site-page-items.ts";
import { sitePagesNavRead } from "#db/site-pages.ts";
import { compact, filter, map, pipe, unique } from "#fp";
import {
  categoryAncestorIds,
  categoryChildren,
  categoryLabel,
  categoryTree,
} from "#shared/category-tree.ts";
import {
  effectivePublicListingsMode,
  type PublicListingsMode,
} from "#shared/public-listings-mode.ts";
import { isQualifyingTierListing } from "#shared/renewal-tier.ts";
import { getIframeMode } from "#shared/request-context.ts";
import {
  buildForest,
  buildNavModel,
  navChainPageIds,
} from "#shared/site-pages/core.ts";
import { loadPageForest } from "#shared/site-pages/load.ts";
import { sitePageItemTargets } from "#shared/site-pages/target.ts";
import type {
  NavModel,
  NavNode,
  ResolvedTarget,
  TargetKey,
  TargetMap,
} from "#shared/site-pages/types.ts";
import {
  navFlags,
  type PublicListingsNav,
  type PublicNavProps,
} from "#templates/public/shared.tsx";
import type { Category, SitePageItem, SitePageItemType } from "#types";
import { classifyForDiscovery } from "./discovery.ts";
import { loadBookableGroupIds } from "./group-liveness.ts";

/** The distinct item ids of one leaf type among the loaded edges. */
const leafIds = (
  items: readonly SitePageItem[],
  type: SitePageItemType,
): number[] =>
  pipe(
    filter((i: SitePageItem) => i.itemType === type),
    map((i: SitePageItem) => i.itemId),
    unique,
  )([...items]);

/** One leaf target entry for the nav target map. */
const leafTargetEntry = (
  type: SitePageItemType,
  row: { id: number; name: string; slug: string },
  live: boolean,
): [TargetKey, ResolvedTarget] => [
  sitePageItemTargets.key(sitePageItemTargets.of(type)(row.id)),
  {
    href: `/ticket/${row.slug}`,
    label: row.name,
    live,
  },
];

/** Resolve every referenced listing/group to its presentation + liveness. */
const resolveTargets = async (
  items: readonly SitePageItem[],
): Promise<TargetMap> => {
  const listingIds = leafIds(items, "listing");
  const groupIds = leafIds(items, "group");
  const [referencedRows, allGroups] = await Promise.all([
    getListingsWithCountsByIds(listingIds),
    // No group leaf renders, no group row is read: the all-groups read exists
    // only to answer the group leaves' liveness.
    groupIds.length > 0 ? groups.getAll() : Promise.resolve([]),
  ]);
  const referenced = compact(referencedRows);
  const referencedGroups = allGroups.filter((group) =>
    groupIds.includes(group.id),
  );
  // A referenced listing is live iff its own booking page serves. It must be
  // active, not a renewal tier, have a standalone public page, and not be a
  // parent projected sold out. One classification over the referenced listings
  // serves the whole set. It loads each parent's children itself, so the
  // sold-out projection is complete.
  const { nonStandaloneChildIds, soldOutParentIds } =
    referenced.length > 0
      ? await classifyForDiscovery(referenced)
      : {
          nonStandaloneChildIds: new Set<number>(),
          soldOutParentIds: new Set<number>(),
        };
  const bookableLeaf = (listing: { id: number }): boolean =>
    !nonStandaloneChildIds.has(listing.id) && !soldOutParentIds.has(listing.id);
  // A group is live iff its /ticket/<group> page serves via the shared
  // groupBookable gate. A regular group needs one standalone-bookable visible
  // member, and a package needs the whole bundle to fit. This matches what the
  // /listings group card and group QR advertise, so the nav cannot link to a
  // dead page. Members and package booking facts are loaded in batches, so a
  // page with many group leaves does not add one query per group.
  const bookableGroupIds = await loadBookableGroupIds(referencedGroups);
  return new Map([
    ...referenced.map((listing) =>
      leafTargetEntry(
        "listing",
        listing,
        listing.active &&
          !isQualifyingTierListing(listing) &&
          bookableLeaf(listing),
      ),
    ),
    ...referencedGroups.map((group) =>
      leafTargetEntry("group", group, bookableGroupIds.has(group.id)),
    ),
  ]);
};

/** Build the public nav view model for the current target (`null` on fixed
 * pages — home, listings, order, terms, contact — which show just the root
 * row). With no current target there is no active chain, so no submenu level
 * can render a leaf. Skip leaf resolution to keep fixed pages to two cached
 * reads. With a target, only the chain pages' leaves render: each level lists
 * one chain page's items. Resolution stops at them, so it never pays for
 * leaves the model will not show. */
export const publicNavModel = async (
  current: TargetKey | null,
): Promise<NavModel> => {
  const { items, navRows } = await loadPageForest();
  // Hidden pages leave the menus. The forest ignores a parent edge whose
  // row is gone. A visible child of a hidden page therefore sits at the top
  // level instead of stranding under an invisible parent. The pageNode
  // builder renders nothing for a hidden child row.
  const visibleRows = navRows.filter((row) => !row.hidden);
  const forest = buildForest(visibleRows, items);
  if (current === null) return buildNavModel(forest, new Map(), current);
  const chainPages = new Set(navChainPageIds(forest, current));
  const renderedLeaves = items.filter(
    (item) => item.itemType !== "page" && chainPages.has(item.pageId),
  );
  return buildNavModel(forest, await resolveTargets(renderedLeaves), current);
};

/** The three small reads behind every public page's nav: is there any news, the
 * pages, and what sits on them. None depends on the others, so one round trip
 * answers all three — which on a cold edge server is one wait instead of
 * three. Each read still fills its own request cache, so anything else on the
 * page that wants the same rows reads them from there. */
const fillNavReads = (): Promise<void> =>
  fillTogether([
    newsExistenceRead,
    reviewsExistenceRead,
    sitePagesNavRead,
    allPageItemsRead,
  ]);

/** The nav key for a booking page's header entity: the group on a group page,
 * the sole listing on a single-listing page. Null — a multi-item combo —
 * keeps the fixed-page fast path: a combo highlights nothing. */
export const bookingNavKey = (
  target: { type: "group" | "listing"; id: number } | null,
): TargetKey | null =>
  target === null
    ? null
    : sitePageItemTargets.key(sitePageItemTargets.of(target.type)(target.id));

const categoryNavNode = (
  category: { id: number; slug: string },
  label: string,
  activeCategoryId: number | undefined,
): NavNode => ({
  active: category.id === activeCategoryId,
  href: `/category/${category.slug}`,
  label,
  live: true,
});

/** The category ids the menu shows: every top-level category, and, on a
 *  category page, that category's path and its direct children. */
const visibleCategoryIds = (
  all: readonly Category[],
  activeCategoryId: number | undefined,
): ReadonlySet<number> => {
  const roots = categoryChildren(all, null).map((category) => category.id);
  if (activeCategoryId === undefined) return new Set(roots);
  return new Set([
    ...roots,
    ...categoryAncestorIds(all, activeCategoryId),
    ...categoryChildren(all, activeCategoryId).map((category) => category.id),
  ]);
};

/** The nav links for the active listings mode. Only the links that the mode
 *  renders are built. Only the current category itself is marked active. */
const loadPublicListingsNav = async (
  mode: PublicListingsMode,
  activeCategoryId?: number,
): Promise<PublicListingsNav> => {
  if (mode === "default" || mode === "hidden") return { kind: mode };
  const all = await getAllCategories();
  if (mode === "categories") {
    return {
      kind: "categories",
      nodes: categoryChildren(all, null).map((category) =>
        categoryNavNode(category, category.name, activeCategoryId),
      ),
    };
  }
  const visible = visibleCategoryIds(all, activeCategoryId);
  return {
    kind: "submenu",
    nodes: categoryTree(all)
      .filter(({ category }) => visible.has(category.id))
      .map(({ category, depth }) =>
        categoryNavNode(
          category,
          categoryLabel(depth, category.name),
          activeCategoryId,
        ),
      ),
  };
};

/** The full prop set {@link PublicNav} renders: the settings-driven page
 * flags, the news flag (see {@link hasNewsPosts}), the category links, and the
 * site-pages tree. Each public handler builds it once per request. */
export const publicNavProps = async (
  current: TargetKey | null,
  activeCategoryId?: number,
): Promise<PublicNavProps> => {
  const mode = effectivePublicListingsMode(
    settingsRead.features.categories,
    settingsRead.publicListingsMode,
  );
  const [, listingsNav] = await Promise.all([
    fillNavReads(),
    loadPublicListingsNav(mode, activeCategoryId),
  ]);
  return {
    ...navFlags(),
    hasNews: await hasNewsPosts(),
    hasReviews:
      settingsRead.reviewsEnabled && !getIframeMode() && (await hasReviews()),
    listingsNav,
    pages: await publicNavModel(current),
  };
};
