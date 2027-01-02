/**
 * Multi-item cart pages: `/ticket/<slug>+<slug>+…`, where a slug can name a
 * PACKAGE group as well as a listing. Slugs are unique across both.
 *
 * An unresolvable slug is dropped, as is an exact repeat. OVERLAP is allowed:
 * two packages sharing a listing book together in one order, each path its own
 * line and row. The cart never restricts what can be booked beyond stock.
 */

import { zip } from "@std/collections/zip";
import { buildPagePackage } from "#booking/page-packages.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { readPage } from "#db/fill-together.ts";
import { groups } from "#db/groups.ts";
import { primeBookingLinks } from "#db/listing-parents.ts";
import { listingsBySlugIndexesPart } from "#db/listings/records.ts";
import { notFoundResponse } from "#features/http/response.ts";
import { requiredMapValue, unique, uniqueBy } from "#fp";
import { idSet } from "#shared/fp/records.ts";
import type { ListingWithCount } from "#types";
import { loadPackageCapacity } from "./child-listings.ts";
import { type CartPackage, loadCartPackagesBySlugs } from "./groups.ts";
import { dropChildListings } from "./page-listings.ts";
import { distinctListings } from "./ticket-listings.ts";
import {
  type BySlugsHandler,
  handleTicket,
  parseQuantityPrefill,
} from "./ticket-submit.ts";

/** One resolved cart item: a standalone listing or a whole package. */
type CartItem =
  | { kind: "listing"; listing: ListingWithCount }
  | ({ kind: "package" } & CartPackage);

/** One resolved cart item for a slug, or null when unbookable or missing. */
const cartItemFor = (
  listing: ListingWithCount | null | undefined,
  pkg: CartPackage | null | undefined,
): CartItem | null => {
  if (listing !== null && listing !== undefined) {
    return listing.active ? { kind: "listing", listing } : null;
  }
  return pkg === null || pkg === undefined ? null : { ...pkg, kind: "package" };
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
  const slugIndices = await Promise.all(slugs.map(hmacHash));
  const indexBySlug = new Map(zip(slugs, slugIndices));
  const cachedPackageSlugs = new Set(
    slugs.filter(
      (slug) =>
        groups.peekByKey(requiredMapValue(indexBySlug, slug))?.isPackage ===
        true,
    ),
  );
  const listingSlugs = slugs.filter((slug) => !cachedPackageSlugs.has(slug));
  const listingIndices = listingSlugs.map((slug) =>
    requiredMapValue(indexBySlug, slug),
  );
  const { listings } = await readPage({
    groups: groups.byKeysPart(slugIndices),
    listings: listingsBySlugIndexesPart(listingIndices),
  });
  const listingBySlug = new Map(zip(listingSlugs, listings));
  const missingSlugs = unique(
    [...listingBySlug].flatMap(([slug, listing]) =>
      listing === null ? [slug] : [],
    ),
  );
  const packageSlugs = unique([...cachedPackageSlugs, ...missingSlugs]);
  const packages = await loadCartPackagesBySlugs(packageSlugs);
  const packageBySlug = new Map(zip(packageSlugs, packages));
  const resolved = slugs.flatMap((slug) => {
    const item = cartItemFor(listingBySlug.get(slug), packageBySlug.get(slug));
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
  distinctListings(
    items.flatMap((item) =>
      item.kind === "listing" ? [item.listing] : item.listings,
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
  const standalone = items.filter((item) => item.kind === "listing");
  const soloChildIds = new Set(
    standalone.flatMap((item) =>
      item.listing.bookableAlone ? [item.listing.id] : [],
    ),
  );
  const listings = cartListings(items);
  await primeBookingLinks(standalone.map((item) => item.listing));
  const topLevelIds = idSet(await dropChildListings(listings));
  const withoutChildren = listings.filter(
    (listing) => topLevelIds.has(listing.id) || soloChildIds.has(listing.id),
  );
  if (withoutChildren.length === 0) return notFoundResponse();
  const survivingIds = idSet(withoutChildren);
  const capacity = await loadPackageCapacity(withoutChildren);
  const activeListings = capacity.ticketsFor(withoutChildren);
  const packages = items.flatMap((item) => {
    if (item.kind === "listing") return [];
    const members = item.listings
      .map((member) => member.id)
      .filter((id) => survivingIds.has(id));
    return [buildPagePackage(item.group, members, item.pricing)];
  });
  const roots = items.map((item) =>
    item.kind === "package" ? item.group : item.listing,
  );
  return handleTicket({
    listings: activeListings,
    mode,
    prefill: parseQuantityPrefill(request, activeListings),
    request,
    selection: { capacity, packages, roots },
    slugs,
  });
};
