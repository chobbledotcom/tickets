import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  getListingRemainingForRange,
  type ListingCapacityRow,
} from "#src/doc.ts";

const documentedCapacityLookup = getListingRemainingForRange satisfies (
  listings: ListingCapacityRow[],
  date: string | null,
  durationDays?: number,
) => Promise<Map<number, number>>;

it("exports the documented capacity range lookup", () => {
  expect(documentedCapacityLookup).toBe(getListingRemainingForRange);
});
