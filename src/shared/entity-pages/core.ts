// effects: pure
/**
 * Entity pages — the pure core of the tabbed admin "edit X" framework.
 * The page supplies its visibility rule. Only visible tabs can serve a
 * request or appear in the tab strip.
 */

import { filter } from "#fp";
import type { SafeHtml } from "#jsx/jsx-runtime.ts";
import { itemAt } from "#shared/required-value.ts";

/** One rendered tab-strip link. */
export interface TabLink {
  active: boolean;
  href: string;
  labelKey: string;
}

/** The canonical URL of a tab — the one place tab URLs are minted. */
export const tabPath = (basePath: string, slug: string): string =>
  slug === "" ? basePath : `${basePath}/${slug}`;

/** Optional controls flanking a page's title: one before the `<h1>`, one
 * after it (a record page's previous/next pager, say). They render as the
 * heading's siblings in one navigation row, so heading navigation announces
 * the record's name alone. Null renders nothing on that side. */
export interface FlankingNav {
  after: SafeHtml | null;
  before: SafeHtml | null;
}

/**
 * The neighbouring items of the one `isCurrent` names, with both ends of the
 * list wrapping around. A pager built from them never falls off the list. A
 * side is null when the current item is missing or is the only item. That side
 * has no neighbour to point at, so a pager renders no arrow for it.
 */
export const wrapAroundNeighbours = <Item>(
  list: readonly Item[],
  isCurrent: (item: Item) => boolean,
): { next: Item | null; previous: Item | null } => {
  const index = list.findIndex((item) => isCurrent(item));
  if (index < 0 || list.length === 1) return { next: null, previous: null };
  const previous = index === 0 ? list.length - 1 : index - 1;
  return {
    next: itemAt(list, (index + 1) % list.length, "Next item is missing"),
    previous: itemAt(list, previous, "Previous item is missing"),
  };
};

/** A bare URL opens the first visible tab. A named URL must match a visible
 * tab. If neither rule selects a tab, the page returns 404. */
export const resolveTabsOrNull = <
  Tab extends { labelKey: string; slug: string },
>(
  tabs: readonly Tab[],
  isVisible: (tab: Tab) => boolean,
  requested: string,
  basePath: string,
): { active: Tab; links: TabLink[] } | null => {
  const visible = tabs.filter(isVisible);
  const active =
    requested === ""
      ? visible[0]
      : visible.find((tab) => tab.slug === requested);
  if (active === undefined) return null;
  return {
    active,
    links: visible.map((tab) => ({
      active: tab === active,
      href: tabPath(basePath, tab.slug),
      labelKey: tab.labelKey,
    })),
  };
};

/** Any action that can opt into the visually separated danger zone. */
export interface DangerTagged {
  /** Renders in the visually separated danger zone (delete, deactivate…). */
  danger?: boolean;
}

/** Split an action list into the plain set and the danger zone, preserving
 * order within each. */
export const splitActions = <A extends DangerTagged>(
  actions: readonly A[],
): { plain: A[]; danger: A[] } => ({
  danger: filter((action: A) => action.danger === true)([...actions]),
  plain: filter((action: A) => action.danger !== true)([...actions]),
});
