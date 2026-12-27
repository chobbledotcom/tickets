import { setGroupPackageMembers } from "#db/groups.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { updateListing } from "#db/listings/records.ts";
import * as itemsValidator from "#features/api/payment-processing/items.ts";
import { loadPaidOrderSnapshot } from "#features/api/payment-processing/snapshot/io.ts";
import type { BookingIntent } from "#shared/booking-intent.ts";
import { bookingIntent } from "#test/features/api/payment-processing/index/helpers.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";

export const validateAllItems = async (
  session: Parameters<typeof itemsValidator.validateAllItems>[0],
  intent: BookingIntent,
): ReturnType<typeof itemsValidator.validateAllItems> =>
  itemsValidator.validateAllItems(
    session,
    intent,
    await loadPaidOrderSnapshot(session.id, intent),
  );

export const listingPair = async (
  parentOverrides: TestListingOverrides = {},
  childOverrides: TestListingOverrides = {},
  linked = true,
): Promise<{
  child: Awaited<ReturnType<typeof createTestListing>>;
  parent: Awaited<ReturnType<typeof createTestListing>>;
}> => {
  const parent = await createTestListing({
    maxAttendees: 5,
    ...parentOverrides,
  });
  const child = await createTestListing({
    maxAttendees: 5,
    ...childOverrides,
  });
  if (linked) await listingChildren.setIds(parent.id, [child.id]);
  return { child, parent };
};

export const nonStandalonePair = async (
  parentOverrides: TestListingOverrides = {},
  childOverrides: TestListingOverrides = {},
): ReturnType<typeof listingPair> => {
  const pair = await listingPair(parentOverrides, {
    bookableAlone: true,
    ...childOverrides,
  });
  await updateListing(pair.child.id, { bookableAlone: false });
  return pair;
};

/** The bundle intent for one member parent and its child: the parent's member
 *  line beside the child's whole line, with the child's folded share recorded
 *  as its allocation. Prices ride the fixtures' 600/200 split. */
export const bundlePairIntent = async (
  group: { id: number },
  pair: { child: { id: number }; parent: { id: number } },
  childQuantity: number,
  foldedQuantity: number,
): Promise<BookingIntent> => {
  await setGroupPackageMembers(group.id, [
    { listingId: pair.parent.id, price: 600 },
  ]);
  return bookingIntent(
    [
      { e: pair.parent.id, k: "p", p: 600, q: 1, r: group.id },
      { e: pair.child.id, p: 200 * childQuantity, q: childQuantity },
    ],
    {
      allocations: [
        {
          childId: pair.child.id,
          parentId: pair.parent.id,
          qty: foldedQuantity,
        },
      ],
    },
  );
};

export const packageParentOrder = async (
  childQuantity: number,
): Promise<{ intent: BookingIntent }> => {
  const group = await createTestGroup({
    isPackage: true,
    name: "Parent bundle",
  });
  const { child, parent } = await nonStandalonePair(
    { groupId: group.id, unitPrice: 600 },
    // The surplus cases carry a two-unit child line: one folded unit plus
    // one standalone unit, inside the child's per-order maximum.
    { maxQuantity: 2, unitPrice: 200 },
  );
  return {
    intent: await bundlePairIntent(group, { child, parent }, childQuantity, 1),
  };
};
