/**
 * Fixtures for the ticket-submit suites: a real page context built from real
 * listings, and a form that carries quantity selections.
 */

import { assert } from "@std/assert";
import { buildBookingTree } from "#booking/build-tree.ts";
import { buildTicketListing, type TicketListing } from "#booking/model.ts";
import { packageQuantityFieldName, quantityFieldName } from "#booking/tree.ts";
import { requireListingWithCount } from "#db/listings/records.ts";
import {
  ctxToBuildTreeInput,
  getTicketContext,
  prepareBookingGroup,
} from "#features/public/ticket-payment.ts";
import {
  type PrepareResult,
  prepareOrder,
} from "#features/public/ticket-submit/prepare.ts";
import type { TicketCtx } from "#features/public/types.ts";
import { FormParams } from "#shared/forms/data.ts";
import { testPackagePrices } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import type { Group, ListingWithCount } from "#types";

export const testTicketContext = async (
  listings: TicketListing[],
  group?: Group,
) => {
  const selection =
    group &&
    (await prepareBookingGroup(
      group,
      group.isPackage ? await testPackagePrices(group) : null,
      listings.map((ticket) => ticket.listing),
    ));
  return getTicketContext(listings, selection);
};

/** The page context for the given listings, as the public routes build it. */
export const ticketContext = async (
  listingIds: number[],
  group?: Group,
): Promise<TicketCtx> => {
  const listings = await Promise.all(
    listingIds.map(async (id) =>
      buildTicketListing(await requireListingWithCount(id), false, undefined),
    ),
  );
  return {
    ...(await testTicketContext(listings, group)),
    listings,
    slugs: listings.map((info) => info.listing.slug),
  };
};

/** The page's booking tree, built the way the submit path builds it. The
 *  bundle-limit refusal reads it, so every form-state check carries one. */
export const pageBookingTree = (ctx: TicketCtx) =>
  buildBookingTree(ctxToBuildTreeInput(ctx));

/** The page context for two fresh listings, for a cart that holds both. */
export const twoListingContext = async (): Promise<{
  ctx: TicketCtx;
  first: ListingWithCount;
  second: ListingWithCount;
}> => {
  const first = await createTestListing({ maxAttendees: 5 });
  const second = await createTestListing({ maxAttendees: 5 });
  return { ctx: await ticketContext([first.id, second.id]), first, second };
};

/** Each count as a form field, named by `nameOf` from its id. */
const countFields = (
  nameOf: (id: number) => string,
  counts: Record<number, number>,
): [string, string][] =>
  Object.entries(counts).map(([id, count]) => [
    nameOf(Number(id)),
    String(count),
  ]);

/** A form that selects the given count for each listing and package, with
 * any other `fields` beside them. */
export const quantityForm = (
  counts: Record<number, number>,
  packageCounts: Record<number, number> = {},
  fields: Record<string, string> = {},
): FormParams =>
  new FormParams([
    ...countFields(quantityFieldName, counts),
    ...countFields(packageQuantityFieldName, packageCounts),
    ...Object.entries(fields),
  ]);

export const prepareTestOrder = async (
  ctx: TicketCtx,
  form: FormParams,
): Promise<Extract<PrepareResult, { ok: true }>> => {
  const result = await prepareOrder(ctx, form);
  assert(result.ok, `prepareOrder refused: ${JSON.stringify(result)}`);
  return result;
};

/** One listing with five places, and the booking page context for it. */
export const oneListingTicketContext = async () => {
  const listing = await createTestListing({ maxAttendees: 5 });
  return { ctx: await ticketContext([listing.id]), listing };
};
