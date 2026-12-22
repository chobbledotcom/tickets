import { projectPart, readPart } from "#db/fill-together.ts";
import { useListingById } from "./listing.ts";
import { capacitySnapshotPart, remainingFromSnapshot } from "./snapshot.ts";
import type { ListingCapacityRow } from "./types.ts";

/** Each listing on the page uses the same span. */
export const listingRemainingPart = (
  listings: ListingCapacityRow[],
  date: string | null,
  durationDays: number,
) =>
  projectPart(capacitySnapshotPart(listings, date, durationDays), (snapshot) =>
    remainingFromSnapshot(snapshot, listings, () => durationDays),
  );

const remainingForListings = (
  ...args: Parameters<typeof listingRemainingPart>
) => readPart(listingRemainingPart(...args));

/** Remaining bookable units for each listing over a date range. */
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
  date: string | null,
  durationDays = 1,
): Promise<Map<number, number> | number | undefined> {
  if (typeof listingsOrId === "number") {
    return useListingById(listingsOrId, undefined, async (listing) =>
      (await remainingForListings([listing], date, durationDays)).get(
        listingsOrId,
      ),
    );
  }
  return remainingForListings(listingsOrId, date, durationDays);
}
