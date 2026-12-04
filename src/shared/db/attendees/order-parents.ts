/**
 * The annotation is purely additive: an `orderToken` shared by the whole
 * checkout, and a `parentListingId` naming which parent a folded child was
 * chosen under.
 *
 * The pairing is recomputed from the persisted edges and the order's own
 * booking set, so neither the free nor the paid path needs parent-awareness.
 *
 * The unique index keeps the same child chosen under two parents as two rows.
 * A unit bought without a parent gets a parent-less remainder row.
 */

import type { ListingBooking } from "#db/attendee-types.ts";
import { listingParents } from "#db/listing-parents.ts";
import { reduce, requiredMapValue } from "#fp";

/** The first parent of each child that is itself booked in this order, keyed by
 * child listing id. Children with no in-order parent are omitted. */
const inOrderParentByChild = async (
  listingIds: readonly number[],
  suppliedParents?: ReadonlyMap<number, readonly number[]>,
): Promise<Map<number, number>> => {
  const parentsByChild =
    suppliedParents ?? (await listingParents.getIdsByKeys(listingIds));
  const bookedInOrder = new Set(listingIds);
  return reduce((result, [childId, parentIds]: [number, readonly number[]]) => {
    const inOrderParent = parentIds.find((parentId) =>
      bookedInOrder.has(parentId),
    );
    return inOrderParent === undefined
      ? result
      : result.set(childId, inOrderParent);
  }, new Map<number, number>())([...parentsByChild]);
};

/**
 * Annotate an order's bookings with a shared `orderToken` and each chosen
 * child's `parentListingId`, recomputed from the persisted parent/child edges.
 *
 * When no booked child has a parent also in the order, the bookings are returned
 * unchanged (token stays "", parent stays 0) so plain bookings carry no metadata
 * — keeping legacy rows and parent-less orders indistinguishable from before.
 *
 * Pre-expanded orders (from `expandChildAllocations`) already carry an
 * `orderToken` and exact `parentListingId`. This function skips recomputation
 * for those to preserve true multi-parent provenance.
 */
export const annotateOrderParents = async <Booking extends ListingBooking>(
  bookings: Booking[],
  parentsByChild?: ReadonlyMap<number, readonly number[]>,
): Promise<Booking[]> => {
  // Pre-expanded orders (expandChildAllocations path) already carry orderToken
  // and exact parentListingId. Skip the edge-based recomputation to preserve
  // true multi-parent provenance — recomputing would overwrite correct parent
  // ids with the lossy "first in-order parent" fallback.
  if (bookings.some((b) => b.orderToken)) return bookings;
  const parentByChild = await inOrderParentByChild(
    bookings.map((b) => b.listingId),
    parentsByChild,
  );
  if (parentByChild.size === 0) return bookings;
  const orderToken = crypto.randomUUID();
  return bookings.map((booking) => ({
    ...booking,
    orderToken,
    ...(parentByChild.has(booking.listingId)
      ? {
          parentListingId: requiredMapValue(parentByChild, booking.listingId),
        }
      : {}),
  }));
};
