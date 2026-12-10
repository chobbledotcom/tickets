// effects: pure
/**
 * Pure data shapes for the site-pages functional core. This module imports
 * nothing but domain types — every
 * value here is plain, serialisable data that the pure functions in `core.ts`
 * transform. No DB, no crypto, no JSX.
 */

import type { RecordTargetKey } from "#db/record-target.ts";
import type { SitePageItem, SitePageItemType, SitePageNavRow } from "#types";

/** A stable string key for any nav target — the composite `(kind, id)` the
 * whole system is keyed on. `sitePageItemTargets.key()` mints it. Everything
 * compares by it. */
export type TargetKey = RecordTargetKey<SitePageItemType>;

/** A leaf's resolved presentation + reachability, produced by the acquire ring
 * (listing/group liveness classification lands here as plain data). */
export interface ResolvedTarget {
  href: string;
  label: string;
  /** false ⇒ the item renders as text, never a link (never a dead link). */
  live: boolean;
}

/** Resolved leaves keyed by {@link TargetKey}. Page targets are derived from the
 * forest itself, so only `listing:`/`group:` keys need appear here. */
export type TargetMap = ReadonlyMap<TargetKey, ResolvedTarget>;

/** The adjacency model the core builds once from the raw rows and reuses.
 * Pure and order-independent (built by sorting the inputs itself). */
export interface Forest {
  /** page id → its nav row. */
  byId: ReadonlyMap<number, SitePageNavRow>;
  /** page id → its items, in `sort_order`. */
  itemsByPage: ReadonlyMap<number, readonly SitePageItem[]>;
  /** child page id → parent page id (only `item_type: "page"` edges). */
  parentByChild: ReadonlyMap<number, number>;
  /** ids of pages with no page-parent, ordered by `(sort_order, id)`. */
  rootIds: readonly number[];
}

/** One rendered nav entry shared by the public site-pages nav and admin nav. */
export interface NavNode {
  /** Highlighted. On desktop the next submenu level nests beneath it. */
  active: boolean;
  /** A heading link starts a block of related links. */
  heading?: boolean;
  href: string;
  /** The extra indent level for a flat list, such as categories. */
  indent?: number;
  label: string;
  /** false ⇒ render as text, not a link (never a dead link). */
  live: boolean;
}

/** One stacked submenu level: one mobile bar and one desktop nesting step. */
export interface NavLevel {
  /** The level's accessible name (the mobile bar's aria-label). */
  label: string;
  /** The level's nodes, in edge order. Never empty — an item-less level is
   * omitted from the model entirely (nothing to render). */
  nodes: readonly NavNode[];
}

/** The full view model the templates render. */
export interface NavModel {
  /** The current PAGE target's own items — what `/page/:slug` lists below its
   * content. Empty for a leaf/off-tree/absent current. */
  currentChildren: readonly NavNode[];
  /** Root page nodes, ordered — spliced between Listings and Contact. */
  rootPageNodes: readonly NavNode[];
  /** Stacked ancestor sibling-sets for the active chain, root-first, each
   * labelled by its page. Empty when the current target has no parent page. */
  submenuLevels: readonly NavLevel[];
}
