/**
 * Multi-item cart pages: `/ticket/<slug>+<slug>+…`, where a slug can name a
 * PACKAGE group as well as a listing. Slugs are unique across both.
 *
 * An unresolvable slug is dropped, as is an exact repeat. OVERLAP is allowed:
 * two packages sharing a listing book together in one order, each path its own
 * line and row. The cart never restricts what can be booked beyond stock.
 */

import { getListingsBySlugs } from "#db/listings/records.ts";
import { unique, uniqueBy } from "#fp";
import { notFoundResponse } from "#routes/response.ts";
import { idSet } from "#shared/fp-records.ts";
import type { Group, ListingWithCount } from "#types";
import { type GroupWithListings, loadCartPackagesBySlugs } from "./groups.ts";
import { dropChildListings } from "./page-listings.ts";
import { buildTicketListingsWithGroupCapacity } from "./ticket-listings.ts";
import { getTicketContext, loadPagePackages } from "./ticket-payment.ts";
import {
  type BySlugsHandler,
  handleTicket,
  parseQuantityPrefill,
} from "./ticket-submit.ts";

/** One resolved cart item: a standalone listing or a whole package. */
type CartItem =
  | { kind: "listing"; listing: ListingWithCount }
  | { kind: "package"; group: Group; members: ListingWithCount[] };

/** The complete package behind each slug that names no listing, keyed by slug.
 * Slugs are unique across listings and packages, so only leftovers can name a
 * package. They resolve in one batch instead of one lookup per slug. */
const cartPackagesBySlug = async (
  slugs: string[],
  listings: (ListingWithCount | null)[],
): Promise<Map<string, GroupWithListings>> => {
  const packageSlugs = unique(
    slugs.filter((_, index) => (listings[index] ?? null) === null),
  );
  const packages = await loadCartPackagesBySlugs(packageSlugs);
  return new Map(
    packageSlugs.flatMap((slug, index) => {
      const pkg = packages[index];
      return pkg ? [[slug, pkg] as const] : [];
    }),
  );
};

/** One resolved cart item for a slug, or null when unbookable or missing. */
const cartItemFor = (
  listing: ListingWithCount | null,
  pkg: GroupWithListings | undefined,
): CartItem | null => {
  if (listing !== null) {
    return listing.active ? { kind: "listing", listing } : null;
  }
  return pkg === undefined
    ? null
    : { group: pkg.group, kind: "package", members: pkg.listings };
};

/** Stable deduplication key that keeps standalone and package paths separate. */
const cartItemKey = (item: CartItem): string =>
  item.kind === "listing"
    ? `listing:${item.listing.id}`
    : `package:${item.group.id}`;

/** Resolve a cart's slugs to items, or null when no slug names a package.
 * The plain multi-listing path owns that case with its stricter 404 rules. */
const resolveCartSlugs = async (
  slugs: string[],
): Promise<CartItem[] | null> => {
  const listings = await getListingsBySlugs(slugs);
  const packagesBySlug = await cartPackagesBySlug(slugs, listings);
  const resolved = slugs.flatMap((slug, index) => {
    const item = cartItemFor(listings[index] ?? null, packagesBySlug.get(slug));
    return item === null ? [] : [item];
  });
  // Drop only an exact repeat of the same standalone listing or package. A
  // listing that also arrives inside a package keeps both paths.
  const items = uniqueBy(cartItemKey)(resolved);
  return items.some((item) => item.kind === "package") ? items : null;
};

/** The cart's listings in item order, with packages expanded to their members.
 * Each listing stays once. Its package and standalone paths remain separate. */
const cartListings = (items: CartItem[]): ListingWithCount[] =>
  uniqueBy((listing: ListingWithCount) => listing.id)(
    items.flatMap((item) =>
      item.kind === "listing" ? [item.listing] : item.members,
    ),
  );

/**
 * Handle a multi-slug booking page that includes at least one package. Returns
 * null when no slug is a package so the caller falls through to the plain
 * multi-listing path. A child reached through a package's member expansion
 * never renders a standalone row because its parent folds it. A non-standalone
 * child slug is dropped like any unbookable slug. A `bookable_alone` child
 * added by its own slug keeps its standalone row beside the parent's fold,
 * just as on a plain multi-listing page. Each package's `PagePackage` carries
 * surviving members, so a child still books through its parent's fold instead
 * of a top-level row.
 */
export const handleCartBySlugs: BySlugsHandler<
  Promise<Response | null>
> = async (request, slugs, mode) => {
  const items = await resolveCartSlugs(slugs);
  if (items === null) return null;
  const soloChildIds = new Set(
    items.flatMap((item) =>
      item.kind === "listing" && item.listing.bookableAlone
        ? [item.listing.id]
        : [],
    ),
  );
  const listings = cartListings(items);
  const dropped = new Set(
    (await dropChildListings(listings)).map((listing) => listing.id),
  );
  const withoutChildren = listings.filter(
    (listing) => dropped.has(listing.id) || soloChildIds.has(listing.id),
  );
  if (withoutChildren.length === 0) return notFoundResponse();
  const survivingIds = idSet(withoutChildren);
  const activeListings =
    await buildTicketListingsWithGroupCapacity(withoutChildren);
  const packages = await loadPagePackages(
    items.flatMap((item) =>
      item.kind === "package"
        ? [
            {
              group: item.group,
              memberListingIds: item.members
                .map((member) => member.id)
                .filter((id) => survivingIds.has(id)),
            },
          ]
        : [],
    ),
  );
  return handleTicket({
    // The page's robots policy follows the SELECTED roots: each package group
    // and explicit standalone listing the visitor picked. It ignores the
    // listings the packages expand into.
    getContext: (listings) =>
      getTicketContext(
        listings,
        undefined,
        packages,
        items.map((item) =>
          item.kind === "package"
            ? { hidden: item.group.hidden }
            : { hidden: item.listing.hidden },
        ),
      ),
    listings: activeListings,
    mode,
    prefill: parseQuantityPrefill(request, activeListings),
    request,
    slugs,
  });
};
