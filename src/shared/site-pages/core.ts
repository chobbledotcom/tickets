// effects: pure
/**
 * The pure, total functional core of the site-pages feature. Every function
 * here is deterministic and side-effect
 * free: plain data in → plain data out. No DB, no crypto, no JSX, no `Request`.
 *
 * The acquire ring loads rows and resolves leaf targets. This core turns them
 * into the forest, nav view model, reorder plans, and cycle or eligibility
 * decisions. The apply ring writes or renders. All the logic worth testing
 * lives here and is exercised by plain-object unit tests.
 */

import { identity, mapById, range, requiredMapValue } from "#fp";
import {
  sitePageItemTargets,
  targetOfPageItem,
} from "#shared/site-pages/target.ts";
import type {
  Forest,
  NavModel,
  NavNode,
  TargetKey,
  TargetMap,
} from "#shared/site-pages/types.ts";
import type { SitePageItem, SitePageItemType, SitePageNavRow } from "#types";

const pageTarget = sitePageItemTargets.of("page");

const pageKey = (id: number): TargetKey =>
  sitePageItemTargets.key(pageTarget(id));

/** Order comparator for pages/items: by `sort_order`, then a stable tiebreak. */
const bySortThen =
  <T>(sortOf: (t: T) => number, tieOf: (t: T) => number) =>
  (a: T, b: T): number =>
    sortOf(a) - sortOf(b) || tieOf(a) - tieOf(b);

const bySortOrderThenId = bySortThen<SitePageNavRow>(
  (p) => p.sortOrder,
  (p) => p.id,
);

const itemOrder = bySortThen<SitePageItem>(
  (i) => i.sortOrder,
  (i) => i.itemId,
);

/** The child → parent map over raw `page`-type edges (first edge wins — the
 * app guarantees at most one parent). Used by the in-transaction cycle guard.
 * Inside the write transaction, the edges form a single-parent tree with no
 * dangling parents (deletes cascade), so no filtering or ordering is needed. */
export const pageParentMapFromEdges = (
  edges: readonly SitePageItem[],
): ReadonlyMap<number, number> => {
  const parentByChild = new Map<number, number>();
  for (const edge of edges) {
    if (edge.itemType === "page" && !parentByChild.has(edge.itemId)) {
      parentByChild.set(edge.itemId, edge.pageId);
    }
  }
  return parentByChild;
};

/**
 * Build the adjacency model from raw rows. Sorts the inputs itself, so it is
 * independent of DB row order (tests feed unordered fixtures). A page is a root
 * iff no `page`-type edge names it as a child.
 */
export const buildForest = (
  pages: readonly SitePageNavRow[],
  items: readonly SitePageItem[],
): Forest => {
  const byId = mapById(identity<SitePageNavRow>)(pages);

  const itemsByPage = new Map<number, SitePageItem[]>();
  for (const item of items) {
    const list = itemsByPage.get(item.pageId);
    if (list) list.push(item);
    else itemsByPage.set(item.pageId, [item]);
  }
  for (const list of itemsByPage.values()) list.sort(itemOrder);

  // First page-parent wins (the app guarantees at most one). An edge whose
  // parent page is not in `byId` is ignored, so the child stays a root.
  // Dangling edges from concurrent deletes or stale adds degrade safely
  // instead of breaking consumers that dereference a parent.
  const parentByChild = pageParentMapFromEdges(
    [...itemsByPage]
      .filter(([pageId]) => byId.has(pageId))
      .flatMap(([, list]) => list),
  );

  const rootIds = [...byId.values()]
    .filter((p) => !parentByChild.has(p.id))
    .sort(bySortOrderThenId)
    .map((p) => p.id);

  return { byId, itemsByPage, parentByChild, rootIds };
};

/** The minimal projection the ancestry/cycle walks read — a full {@link Forest}
 * satisfies it, and the in-transaction cycle guard builds just this. */
export type ParentLinks = Pick<Forest, "parentByChild">;

/**
 * The ancestor page ids of `pageId`, root-first, excluding the node itself.
 * A chain can use each stored parent link at most once. A walk still running
 * after that many steps proves a corrupt cyclic edge set and throws loudly.
 * The app guarantees an acyclic tree, so a cycle is surfaced, not absorbed.
 */
export const ancestorsOf = (forest: ParentLinks, pageId: number): number[] => {
  const chain: number[] = [];
  let cursor = forest.parentByChild.get(pageId);
  for (const _step of range(0, forest.parentByChild.size)) {
    if (cursor === undefined) break;
    chain.push(cursor);
    cursor = forest.parentByChild.get(cursor);
  }
  if (cursor !== undefined) {
    throw new Error(`site_pages: cycle detected above page ${pageId}`);
  }
  return chain.reverse();
};

/**
 * Check whether placing `candidatePageId` under `parentPageId` creates a cycle.
 * It does iff the candidate is the parent or an ancestor of the parent. Adding
 * that edge closes a loop. A descendant is *not* a cycle risk here. It is
 * blocked by the single-parent rule instead.
 */
export const wouldCreateCycle = (
  forest: ParentLinks,
  parentPageId: number,
  candidatePageId: number,
): boolean =>
  candidatePageId === parentPageId ||
  ancestorsOf(forest, parentPageId).includes(candidatePageId);

/**
 * Pages that can become a child of `currentPageId`. Must be unparented
 * (single-parent rule), not the page itself, and cycle-free. Ordered by
 * `(sort_order, id)` for a stable picker.
 */
export const eligibleChildPages = (
  forest: Forest,
  currentPageId: number,
): SitePageNavRow[] =>
  [...forest.byId.values()]
    .filter(
      (p) =>
        p.id !== currentPageId &&
        !forest.parentByChild.has(p.id) &&
        !wouldCreateCycle(forest, currentPageId, p.id),
    )
    .sort(bySortOrderThenId);

/**
 * Plan an adjacent-swap reorder: the two keys whose `sort_order` to exchange to
 * move `target` one step in `dir`, or null at a boundary or when absent. Both
 * root-page and within-page reorders flow through this function. The apply ring
 * executes the swap.
 */
/** Slugs that shadow a core route or nav label — rejected for a page. */
const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "api",
  "contact",
  "home",
  "listings",
  "news",
  "order",
  "page",
  "terms",
  "ticket",
]);

/** Is `slug` a reserved word a page must not take (nav/route confusion)? */
export const isReservedSlug = (slug: string): boolean =>
  RESERVED_SLUGS.has(slug.trim().toLowerCase());

// ─── Nav model ──────────────────────────────────────────────────

/** Find the page that anchors the contextual nav for `current`. For a page
 * target it is the page itself. For a leaf it is the containing page, broken
 * deterministically by the occurrence's edge `sort_order`, then page id (N6).
 * Null when the target is not on the tree. */
const anchorPageId = (
  forest: Forest,
  current: TargetKey | null,
): number | null => {
  if (current === null) return null;
  const { kind, id } = sitePageItemTargets.fromKey(current);
  if (kind === "page") return forest.byId.has(id) ? id : null;
  // A leaf can sit under several pages. Pick by the occurrence's own edge
  // `sort_order`, then page id. The parent page's root order is unused while
  // the page is nested.
  const candidates: { edgeOrder: number; pageId: number }[] = [];
  for (const [pid, list] of forest.itemsByPage) {
    const match = list.find((i) => i.itemType === kind && i.itemId === id);
    if (match && forest.byId.has(pid)) {
      candidates.push({ edgeOrder: match.sortOrder, pageId: pid });
    }
  }
  candidates.sort((x, y) => x.edgeOrder - y.edgeOrder || x.pageId - y.pageId);
  return candidates[0]?.pageId ?? null;
};

/** The page ids of the active nav chain, root-first: the anchor page and its
 * ancestors. Empty when `current` is null or sits on no page. Only these
 * pages' items render in the model, so the leaf resolution for a target can
 * stop at them instead of the whole tree. */
export const navChainPageIds = (
  forest: Forest,
  current: TargetKey | null,
): number[] => {
  const anchor = anchorPageId(forest, current);
  return anchor === null ? [] : [...ancestorsOf(forest, anchor), anchor];
};

/**
 * Build the public nav view model: shallow root page nodes, stacked submenu
 * levels for the active chain (root-first), and which root to highlight. Pure:
 * forest + resolved leaves + "where am I" → the whole model.
 *
 * Active is marked **per level**, not by a global key. At most one node per
 * level is active: the next chain page, or in the deepest level, the current
 * leaf. A leaf attached to several pages therefore highlights only the
 * occurrence on the chosen N6 path, never every occurrence of its `listing:id`.
 */
export const buildNavModel = (
  forest: Forest,
  targets: TargetMap,
  current: TargetKey | null,
): NavModel => {
  const chain = navChainPageIds(forest, current);
  const activeRootId = chain[0] ?? null;
  const deepest = chain.length - 1;
  const currentIsLeaf =
    current !== null && sitePageItemTargets.fromKey(current).kind !== "page";

  // The single node key to highlight in level `i`. Levels above the deepest
  // highlight the next chain page, and the deepest highlights the current leaf.
  const activeKeyAt = (i: number): TargetKey | null =>
    i < deepest
      ? pageKey(chain[i + 1] as number)
      : currentIsLeaf
        ? current
        : null;

  const leafNode = (item: SitePageItem, active: boolean): NavNode | null => {
    const key = sitePageItemTargets.key(targetOfPageItem(item));
    const t = targets.get(key);
    return t ? { active, href: t.href, label: t.label, live: t.live } : null;
  };

  const pageNode = (id: number, active: boolean): NavNode | null => {
    const row = forest.byId.get(id);
    return row
      ? { active, href: `/page/${row.slug}`, label: row.name, live: true }
      : null;
  };

  // Exhaustive per-type dispatch (schema spine): leaves resolve from the
  // TargetMap, and a page resolves from the forest. Every node is shallow —
  // the levels carry the depth, not nested children.
  const NODE_BUILDERS: Record<
    SitePageItemType,
    (item: SitePageItem, active: boolean) => NavNode | null
  > = {
    group: leafNode,
    listing: leafNode,
    page: (item, active) => pageNode(item.itemId, active),
  };

  const levelOf = (pageId: number, i: number): NavNode[] => {
    const activeKey = activeKeyAt(i);
    return (forest.itemsByPage.get(pageId) ?? [])
      .map((item) => {
        const key = sitePageItemTargets.key(targetOfPageItem(item));
        return NODE_BUILDERS[item.itemType](item, key === activeKey);
      })
      .filter((n): n is NavNode => n !== null);
  };

  // Each chain page yields one labelled level. An item-less level (only ever
  // the deepest, since levels above hold the next chain page) is dropped.
  // There is nothing to render, and an empty <ul>/nav bar is invalid markup.
  const rawLevels = chain.map((pageId, i) => ({
    label: requiredMapValue(forest.byId, pageId).name,
    nodes: levelOf(pageId, i),
  }));

  return {
    // A page current's own items are the deepest level's nodes (N7). A leaf
    // current's deepest level lists its siblings, which are not children.
    currentChildren:
      currentIsLeaf || rawLevels.length === 0
        ? []
        : rawLevels[rawLevels.length - 1]!.nodes,
    rootPageNodes: forest.rootIds
      .map((id) => pageNode(id, id === activeRootId))
      .filter((n): n is NavNode => n !== null),
    submenuLevels: rawLevels.filter((level) => level.nodes.length > 0),
  };
};
