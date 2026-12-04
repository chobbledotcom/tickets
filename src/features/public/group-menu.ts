// effects: pure
/**
 * The menu's group links and the `/listings` group filter that they open.
 * A group appears only when the request already decided that a visitor can
 * book something in it, so a link never opens an empty filter.
 */

import { map, pipe, sort } from "#fp";

/** The query parameter that narrows `/listings` to one group. */
export const GROUP_QUERY_PARAM = "group";

/** One group link in the site menu. */
export type GroupMenuLink = {
  readonly href: string;
  readonly label: string;
};

/** The address that shows one group's items on the listings page. */
export const groupMenuHref = (slug: string): string =>
  `/listings?${GROUP_QUERY_PARAM}=${encodeURIComponent(slug)}`;

/** The part of a group that a menu link and the filter read. */
export type NamedGroup = {
  readonly name: string;
  readonly slug: string;
};

/** The group links, in group-name order. */
export const groupMenuLinks = (
  groups: readonly { readonly group: NamedGroup }[],
): GroupMenuLink[] =>
  pipe(
    sort(
      (a: { readonly group: NamedGroup }, b: { readonly group: NamedGroup }) =>
        a.group.name.localeCompare(b.group.name),
    ),
    map(({ group }: { readonly group: NamedGroup }) => ({
      href: groupMenuHref(group.slug),
      label: group.name,
    })),
  )([...groups]);

/** The group a raw `?group=` value names, or null for no choice. An unknown,
 * hidden, deleted, or unbookable slug falls back to no choice, the same
 * fallback the admin group filter uses. */
export const groupBySlug = <
  Entry extends { readonly group: { readonly slug: string } },
>(
  groups: readonly Entry[],
  raw: string | null,
): Entry | null =>
  raw === null
    ? null
    : (groups.find(({ group }) => group.slug === raw) ?? null);
