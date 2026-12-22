import { useListingById } from "./listing.ts";
import {
  type CapacitySnapshot,
  loadCapacitySnapshot,
  remainingFromSnapshot,
} from "./snapshot.ts";
import type { ListingCapacityRow } from "./types.ts";

const remainingForListings = async (
  listings: ListingCapacityRow[],
  range: string | null | CapacitySnapshot,
  durationDays: number,
) => {
  const snapshot =
    range === null || typeof range === "string"
      ? await loadCapacitySnapshot(listings, range, durationDays)
      : range;
  return remainingFromSnapshot(snapshot, listings, () => snapshot.days.length);
};

/** Each listing uses the full range. A page can supply its own snapshot. */
export function getListingRemainingForRange(
  listings: ListingCapacityRow[],
  snapshot: CapacitySnapshot,
): Promise<Map<number, number>>;
export function getListingRemainingForRange(
  listings: ListingCapacityRow[],
  date: string | null,
  durationDays?: number,
): Promise<Map<number, number>>;
export function getListingRemainingForRange(
  listingId: number,
  date: string | null,
  durationDays?: number,
): Promise<number | undefined>;
export async function getListingRemainingForRange(
  listingsOrId: ListingCapacityRow[] | number,
  range: string | null | CapacitySnapshot,
  durationDays = 1,
): Promise<Map<number, number> | number | undefined> {
  if (typeof listingsOrId === "number") {
    return useListingById(listingsOrId, undefined, async (listing) =>
      (await remainingForListings([listing], range, durationDays)).get(
        listingsOrId,
      ),
    );
  }
  return remainingForListings(listingsOrId, range, durationDays);
}
