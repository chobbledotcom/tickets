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

import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPart,
  whenPart,
} from "#db/fill-together.ts";
import { getGroupsInOrder } from "#db/groups.ts";
import { rootCategories, rootPages } from "#db/nav-roots.ts";
import { publicPageCache } from "#db/public-page-reads.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allCategoriesPart } from "#features/categories/db.ts";
import {
  categoryAncestorIds,
  categoryChildren,
  categoryTree,
  compareCategories,
} from "#features/categories/tree.ts";
import { hasNewsPostsPart } from "#features/news/db.ts";
import { hasReviewsPart } from "#features/reviews/db.ts";
import {
  buildForest,
  buildNavModel,
  navChainPageIds,
  pageNavNode,
} from "#features/site-pages/core.ts";
import { sitePagesNavPart } from "#features/site-pages/db.ts";
import { allPageItemsPart } from "#features/site-pages/items-db.ts";
import { loadPageForest } from "#features/site-pages/load.ts";
import { sitePageItemTargets } from "#features/site-pages/target.ts";
import type {
  NavModel,
  NavNode,
  ResolvedTarget,
  TargetKey,
  TargetMap,
} from "#features/site-pages/types.ts";
import { filter, map, pipe, unique } from "#fp";
import { isStandaloneBookable } from "#shared/listings/visibility.ts";
import {
  effectivePublicListingsMode,
  type PublicListingsMode,
} from "#shared/public/listings-mode.ts";
import { isQualifyingTierListing } from "#shared/renewal/tier.ts";
import { getIframeMode } from "#shared/request/context.ts";
import {
  navFlags,
  type PublicListingsNav,
  type PublicNavProps,
} from "#templates/public/shared.tsx";
import type { Category, SitePageItem, SitePageItemType } from "#types";
import { loadCatalog, selectedCatalog } from "./group-liveness.ts";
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
  if (items.length === 0) return new Map();
  const listingIds = leafIds(items, "listing");
  const groupIds = leafIds(items, "group");
  const referencedGroups = await getGroupsInOrder(groupIds);
  const rows = await selectedCatalog(referencedGroups, listingIds);
  const { classification, groups } = await loadCatalog(
    rows,
    knownPart(null),
    "linked",
  );
  const bookableLeaf = isStandaloneBookable(
    classification.nonStandaloneChildIds,
    classification.soldOutParentIds,
  );
  const bookableGroupIds = new Set(groups.map(({ group }) => group.id));
  return new Map([
    ...rows.listings.map((listing) =>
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
  activeCategorySlug: string | undefined,
  fresh: boolean,
) => {
  if (mode === "default" || mode === "hidden") return "none";
  return fresh && activeCategorySlug === undefined ? "roots" : "tree";
};

type MenuSection = "news" | "reviews" | "page";

/** The menu supplies its own reads, even when the page needs nothing else. */
export const publicMenu = (
  current: TargetKey | null,
  {
    activeCategorySlug,
    section,
  }: {
    activeCategorySlug?: string;
    section?: MenuSection;
  } = {},
): PagePart<PublicNavProps> => {
  const mode = effectivePublicListingsMode(
    settingsRead.features.categories,
    settingsRead.publicListingsMode,
  );
  const showReviews = settingsRead.reviewsEnabled && !getIframeMode();
  const fresh = publicPageCache() !== undefined;
  const source = categorySource(mode, activeCategorySlug, fresh);
  return combinePageParts(
    {
      categories: whenPart(source === "tree", allCategoriesPart, undefined),
      hasNews: whenPart(section !== "news", hasNewsPostsPart, true),
      hasReviews: whenPart(
        showReviews && section !== "reviews",
        hasReviewsPart,
        showReviews,
      ),
      pages:
        current === null
          ? projectPart(rootPages.part(), () => publicNavModel(null))
          : combinePageParts(
              { items: allPageItemsPart(), pages: sitePagesNavPart() },
              () => publicNavModel(current),
            ),
      roots: whenPart(source === "roots", rootCategories.part, undefined),
    },
    async ({ categories, hasNews, hasReviews, pages }) => {
      const activeCategoryId =
        activeCategorySlug === undefined
          ? undefined
          : categories?.find((category) => category.slug === activeCategorySlug)
              ?.id;
      return {
        ...navFlags(),
        hasNews,
        hasReviews,
        listingsNav: await loadPublicListingsNav(
          mode,
          activeCategoryId,
          categories,
        ),
        pages,
      };
    },
  );
};
