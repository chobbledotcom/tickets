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
import { type FillableRead, fillTogether } from "#db/fill-together.ts";
import { groups } from "#db/groups.ts";
import { addPageImageUrls, pageImageReads } from "#db/image-urls.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { rootCategories, rootPages } from "#db/nav-roots.ts";
import { hasNewsPosts, newsExistenceRead } from "#db/news-posts.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { hasReviews, reviewsExistenceRead } from "#db/reviews.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allPageItemsRead } from "#db/site-page-items.ts";
import { sitePagesNavRead } from "#db/site-pages.ts";
import { compact, filter, map, pipe, unique } from "#fp";
import {
  categoryAncestorIds,
  categoryChildren,
  categoryTree,
  compareCategories,
} from "#shared/category-tree.ts";
import { isStandaloneBookable } from "#shared/listing-visibility.ts";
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
  pageNavNode,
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
import type { TicketSharedContext } from "./types.ts";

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
  const bookableLeaf = isStandaloneBookable(
    nonStandaloneChildIds,
    soldOutParentIds,
  );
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

/** Fixed pages show only the root links. A target also needs the items on
 * each page in its active chain. */
export const publicNavModel = async (
  current: TargetKey | null,
): Promise<NavModel> => {
  if (current === null) {
    const pages = await rootPages.getAll();
    return {
      currentChildren: [],
      rootPageNodes: pages.map((page) => pageNavNode(page, false)),
      submenuLevels: [],
    };
  }
  const { items, navRows } = await loadPageForest();
  // Hidden pages leave the menus. The forest ignores a parent edge whose
  // row is gone. A visible child of a hidden page therefore sits at the top
  // level instead of stranding under an invisible parent. The pageNode
  // builder renders nothing for a hidden child row.
  const visibleRows = navRows.filter((row) => !row.hidden);
  const forest = buildForest(visibleRows, items);
  const chainPages = new Set(navChainPageIds(forest, current));
  const renderedLeaves = items.filter(
    (item) => item.itemType !== "page" && chainPages.has(item.pageId),
  );
  return buildNavModel(forest, await resolveTargets(renderedLeaves), current);
};

/** The nav key for a booking page's header entity: the group on a group page,
 * the sole listing on a single-listing page. Null — a multi-item combo —
 * keeps the fixed-page fast path: a combo highlights nothing. */
export const bookingNavKey = (
  target: TicketSharedContext["galleryTarget"],
): TargetKey | null =>
  target === null
    ? null
    : sitePageItemTargets.key(sitePageItemTargets.of(target.type)(target.id));

const categoryNavNode = (
  category: { id: number; slug: string },
  label: string,
  indent: number,
  activeCategoryId: number | undefined,
): NavNode => ({
  active: category.id === activeCategoryId,
  href: `/category/${category.slug}`,
  indent,
  label,
  live: true,
});

/** The category ids the menu shows: every top-level category, and, on a
 *  category page, that category's path and its direct children. */
const visibleCategoryIds = (
  all: readonly Category[],
  activeCategoryId: number,
): ReadonlySet<number> =>
  new Set([
    ...categoryChildren(all, null).map((category) => category.id),
    ...categoryAncestorIds(all, activeCategoryId),
    ...categoryChildren(all, activeCategoryId).map((category) => category.id),
  ]);

/** The nav links for the active listings mode. Only the links that the mode
 *  renders are built. Only the current category itself is marked active. */
const loadPublicListingsNav = async (
  mode: PublicListingsMode,
  activeCategoryId: number | undefined,
  all: readonly Category[] | undefined,
): Promise<PublicListingsNav> => {
  if (mode === "default" || mode === "hidden") return { kind: mode };
  if (!all || mode === "categories" || activeCategoryId === undefined) {
    const roots = all
      ? categoryChildren(all, null)
      : (await rootCategories.getAll()).toSorted(compareCategories);
    return {
      kind: mode,
      nodes: roots.map((category) =>
        categoryNavNode(category, category.name, 0, activeCategoryId),
      ),
    };
  }
  const visible = visibleCategoryIds(all, activeCategoryId);
  return {
    kind: "submenu",
    nodes: categoryTree(all)
      .filter(({ category }) => visible.has(category.id))
      .map(({ category, depth }) =>
        categoryNavNode(category, category.name, depth, activeCategoryId),
      ),
  };
};

/** Category pages already hold the tree. Private requests reuse the isolate cache. */
const categorySource = (
  mode: PublicListingsMode,
  activeCategoryId: number | undefined,
  fresh: boolean,
) => {
  if (mode === "default" || mode === "hidden") return "none";
  return fresh && activeCategoryId === undefined ? "roots" : "tree";
};

type MenuSection = "news" | "reviews" | "page";

/** A news or reviews page already knows that its section has content. */
const pageMenuReads = (
  current: TargetKey | null,
  section: MenuSection | undefined,
  showReviews: boolean,
) => [
  ...(section === "news" ? [] : [newsExistenceRead]),
  ...(showReviews && section !== "reviews" ? [reviewsExistenceRead] : []),
  ...(current === null
    ? [rootPages.read]
    : [sitePagesNavRead, allPageItemsRead]),
];

/** The full prop set {@link PublicNav} renders: the settings-driven page
 * flags, the news flag (see {@link hasNewsPosts}), the category links, and the
 * site-pages tree. Each public handler builds it once per request. */
export const publicNavProps = async (
  current: TargetKey | null,
  {
    activeCategoryId,
    content,
    pageReads = [],
    section,
  }: {
    activeCategoryId?: number;
    content?: string | null;
    pageReads?: FillableRead[];
    section?: MenuSection;
  } = {},
): Promise<PublicNavProps> => {
  const mode = effectivePublicListingsMode(
    settingsRead.features.categories,
    settingsRead.publicListingsMode,
  );
  const showReviews = settingsRead.reviewsEnabled && !getIframeMode();
  const fresh = publicPageCache() !== undefined;
  const texts =
    content === undefined ? null : [content, settingsRead.siteFooter];
  const source = categorySource(mode, activeCategoryId, fresh);
  const [, categories] = await Promise.all([
    fillTogether([
      ...pageReads,
      ...pageMenuReads(current, section, showReviews),
      ...(source === "roots" ? [rootCategories.read] : []),
      ...(fresh && texts ? pageImageReads(texts) : []),
    ]),
    source === "tree" ? getAllCategories() : undefined,
    !fresh && texts ? addPageImageUrls(texts) : undefined,
  ]);
  return {
    ...navFlags(),
    hasNews: section === "news" || (await hasNewsPosts()),
    hasReviews: showReviews && (section === "reviews" || (await hasReviews())),
    listingsNav: await loadPublicListingsNav(
      mode,
      activeCategoryId,
      categories,
    ),
    pages: await publicNavModel(current),
  };
};
