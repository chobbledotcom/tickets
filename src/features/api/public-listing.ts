import { buildTicketListing, type TicketListing } from "#booking/model.ts";
import { getGroupRemainingByListingId } from "#db/attendees/capacity/groups.ts";
import { getActiveHolidays } from "#db/holidays.ts";
import { hydrateListingLinks, listingChildren } from "#db/listing-parents.ts";
import { compact } from "#fp";
import { isRegistrationClosed } from "#routes/format.ts";
import type { DiscoveryClassification } from "#routes/public/discovery.ts";
import { buildTicketListingsWithGroupCapacity } from "#routes/public/ticket-listings.ts";
import { getAvailableDates } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { availableDayCounts, dayPriceFor, type ListingWithCount } from "#types";

/** The plain listing fields shared by the public API shape and the syndication
 * feed item — name, slug, description, and the optional event date. */
export type CoreListingFields = {
  name: string;
  slug: string;
  description: string;
  date: string | null;
};

/** @unread-fields external-output: apiResponse serialises the complete public listing. */
export type PublicListing = CoreListingFields & {
  location: string | null;
  /** Filename of the listing's primary image, or `null` when it has none. Like
   * `date`/`location`, the model's empty-string convention is normalised to
   * `null` at this API boundary so clients can branch on absence uniformly. */
  imageUrl: string | null;
  /** Operator-provided alt text for `imageUrl`, or `null` when unset. Lets
   * API-driven storefronts render the image accessibly. */
  imageAltText: string | null;
  unitPrice: number;
  canPayMore: boolean;
  maxPrice: number;
  nonTransferable: boolean;
  purchaseOnly: boolean;
  fields: string;
  listingType: string;
  /** True when visitors choose how many days to book. Price comes from
   * `dayPrices` rather than `unitPrice`. */
  customisableDays: boolean;
  /** Offered day counts mapped to their price (minor units). Present only for
   * customisable-days listings. */
  dayPrices?: Record<number, number>;
  isSoldOut: boolean;
  isClosed: boolean;
  maxPurchasable: number;
  availableDates?: string[];
  /** The required children a buyer must choose from when booking this listing as
   * a parent. Chosen quantities total the parent quantity. Present only on a
   * parent detail endpoint so clients know valid child slugs, prices, and
   * inputs before posting a booking. */
  children?: PublicListing[];
};

/** `groupRemaining`, when defined, clamps the displayed sold-out state to
 * the group's combined cap. The sold-out and max-purchasable core is the
 * shared {@link buildTicketListing}, which web cards and parent-sold-out
 * discovery also use. Both the API and web compute bookability the same way. */
export const toPublicListing = (
  listing: ListingWithCount,
  closed: boolean,
  availableDates: string[] | undefined,
  groupRemaining: number | undefined,
): PublicListing =>
  resolvedToPublicListing(
    { ...buildTicketListing(listing, closed, groupRemaining), listing },
    availableDates,
  );

/** The public shape of an ALREADY availability-resolved {@link TicketListing}
 * (the booking ctx hydrates members and their children once — no re-query). */
export const resolvedToPublicListing = (
  resolved: TicketListing,
  availableDates: string[] | undefined,
): PublicListing => {
  const { isClosed: closed, isSoldOut, listing, maxPurchasable } = resolved;
  return {
    canPayMore: listing.canPayMore,
    customisableDays: listing.customisableDays,
    date: listing.date || null,
    description: listing.description,
    fields: listing.fields,
    imageAltText: listing.imageAltText || null,
    imageUrl: listing.imageUrl || null,
    isClosed: closed,
    isSoldOut,
    listingType: listing.listingType,
    location: listing.location || null,
    maxPrice: listing.maxPrice,
    maxPurchasable,
    name: listing.name,
    nonTransferable: listing.nonTransferable,
    purchaseOnly: listing.purchaseOnly,
    slug: listing.slug,
    unitPrice: listing.unitPrice,
    ...(availableDates ? { availableDates } : {}),
    // availableDayCounts only yields priced counts, so dayPriceFor is non-null.
    ...(listing.customisableDays
      ? {
          dayPrices: Object.fromEntries(
            availableDayCounts(listing).map((n) => [
              n,
              requireValue(
                dayPriceFor(listing, n),
                `Missing day price for listing ${listing.id} (${n} days)`,
              ),
            ]),
          ),
        }
      : {}),
  };
};

/** Project public listings for discovery endpoints: omit non-standalone
 *  children, clamp group capacity, and mark parents with no bookable child as
 *  sold out. Shared by `/api/listings` and `/api/categories/:slug` so both
 *  surfaces report identical bookability. */
export const toPublicDiscoveryListings = async (
  visibleListings: ListingWithCount[],
  classification: Promise<DiscoveryClassification>,
): Promise<PublicListing[]> => {
  const { nonStandaloneChildIds, soldOutParentIds } = await classification;
  const bookableListings = visibleListings.filter(
    (e) => !nonStandaloneChildIds.has(e.id),
  );
  const groupRemaining = await getGroupRemainingByListingId(bookableListings);
  return bookableListings.map((e) => {
    const publicListing = toPublicListing(
      e,
      isRegistrationClosed(e),
      undefined,
      groupRemaining.get(e.id),
    );
    return soldOutParentIds.has(e.id)
      ? { ...publicListing, isSoldOut: true, maxPurchasable: 0 }
      : publicListing;
  });
};

/** Resolve a listing row to its public shape with its closed flag and
 * group-remaining clamp. The caller supplies only `availableDates`, which
 * differ per surface. This is the single place the API builds a
 * {@link PublicListing} with live availability. It uses the shared
 * {@link buildTicketListingsWithGroupCapacity} web pipeline as a batch of one. */
export const toResolvedPublicListing = async (
  listing: ListingWithCount,
  availableDates: string[] | undefined,
): Promise<PublicListing> => {
  const resolved = await buildTicketListingsWithGroupCapacity([listing]);
  return resolvedToPublicListing(
    requireValue(resolved[0], `Missing resolved listing for ${listing.id}`),
    availableDates,
  );
};

/** Map a parent's required children to a per-child result. Returns null when
 * the listing has no child edges so the caller can omit the field. This is
 * the one place the API loads children, so detail and availability surfaces
 * never drift on which children they report. */
export const mapParentChildren = async <T>(
  parent: ListingWithCount,
  map: (child: ListingWithCount) => T | Promise<T>,
): Promise<T[] | null> => {
  const children =
    (await hydrateListingLinks(listingChildren, [parent.id])).listingsByKey.get(
      parent.id,
    ) ?? [];
  return children.length === 0 ? null : Promise.all(children.map(map));
};

/** The public shape of each required child of a parent, for the detail endpoint.
 * Children carry their own price, inputs, and availability so a client can pick
 * a valid one before booking. A daily child reports its own bookable start
 * dates. Returns an empty array for a non-parent listing.
 *
 * Inactive (`active=0`) children are omitted because `toPublicListing` does not
 * expose `active`. Otherwise an inactive child with spare capacity reads
 * `isClosed:false` and positive `maxPurchasable` while booking rejects it
 * (`childActive` in model.ts). The detail endpoint must not advertise children
 * that booking rejects. It applies the same `active` predicate as
 * `buildChildAvailability`. */
export const buildChildPublicListings = async (
  parent: ListingWithCount,
): Promise<PublicListing[]> =>
  compact(
    (await mapParentChildren(parent, async (child) =>
      child.active
        ? toResolvedPublicListing(
            child,
            child.listingType === "daily"
              ? getAvailableDates(child, await getActiveHolidays())
              : undefined,
          )
        : null,
    )) ?? [],
  );
