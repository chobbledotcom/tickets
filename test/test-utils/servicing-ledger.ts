/**
 * Shared helpers for the servicing §22 ledger tests (service costs & listing
 * profit). These are split across several `ledger-*.test.ts` files under
 * `test/shared/db/attendees/servicing/`; the fixtures and assertions they all
 * lean on live here so no two files carry their own copy.
 */
import { assertExists, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { allTransfers } from "#accounting/queries.ts";
import {
  getListingWithCount,
  invalidateListingsCache,
} from "#db/listings/records.ts";
import type { Transfer } from "#shared/ledger/types.ts";
import { expectFlashError } from "#test-utils/assertions/redirect.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { postListingSale } from "#test-utils/ledger.ts";
import { recordServiceCost } from "#test-utils/servicing.ts";

/** The default service date every cost-recording fixture stamps its leg with. */
export const SERVICE_DATE = "2026-07-01T00:00:00.000Z";

/** The ledger transfers of a single `kind` (e.g. `service_cost`). */
export const transfersOfKind = async (kind: string): Promise<Transfer[]> =>
  (await allTransfers()).filter((t) => t.kind === kind);

/** The listing row's profit, reading through a fresh listings cache so a
 *  just-recorded cost is reflected. */
export const listingProfitOf = async (listingId: number): Promise<number> => {
  invalidateListingsCache();
  return (await getListingWithCount(listingId))!.profit;
};

/** Record a £90 "Boiler part" cost against the servicing event. */
export const recordBoilerCost = async (
  servicingId: number,
  listingId: number,
): Promise<number> => {
  const { id } = await recordServiceCost({
    amount: 9000,
    listingId,
    memo: "Boiler part",
    occurredAt: SERVICE_DATE,
    servicingId,
  });
  return id;
};

/** Post a £200 customer sale against `listingId` (the income side of a profit
 *  assertion, so cost/profit can be checked against real revenue). */
export const postCustomerSale = async (listingId: number): Promise<void> => {
  const { attendee } = await createTestAttendeeDirect(
    listingId,
    "Customer",
    "c@example.com",
  );
  await postListingSale({ attendeeId: attendee.id, gross: 20000, listingId });
};

/** Neither a refused new cost nor a refused correction can post any ledger leg. */
export const expectCostFormError = async (
  response: Response,
  servicingId: number,
  before: number,
  kind: "create" | "edit",
): Promise<void> => {
  const path = `/admin/servicing/${servicingId}`;
  if (kind === "create") {
    expect(response.status).toBe(422);
    const body = await response.text();
    assertStringIncludes(body, `action="${path}"`);
    assertStringIncludes(body, 'role="alert"');
  } else {
    expect(response.status).toBe(302);
    const location = response.headers.get("location");
    assertExists(location);
    assertStringIncludes(location, path);
    expectFlashError(response);
  }
  expect((await allTransfers()).length).toBe(before);
};
