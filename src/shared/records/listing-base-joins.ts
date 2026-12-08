/** The listing joins that every write path shares: attribute options, group
 *  membership, and per-day prices. The admin form, the JSON API, and the
 *  example-data seeder all run this code inside the row's transaction. */

import { listingAttributeOptions, splitOptionIds } from "#db/attributes.ts";
import { setListingCategoriesTx } from "#db/categories.ts";
import type { TxScope } from "#db/client.ts";
import { listingGroups } from "#db/groups/table.ts";
import { setListingGroupsTx } from "#db/groups.ts";
import { writeListingDayCounts } from "#db/listing-prices.ts";
import { missingIdsInTableTx, refuseTheWriteOn } from "#db/transaction.ts";
import type {
  ListingCategoryAssignment,
  ListingInput,
} from "#shared/records/listing-fields.ts";
import type { DayPrices } from "#types";

/** A listing write's related data, prepared before the row write so it commits
 *  in the same transaction. */
export type PreparedListingBaseJoins = {
  attributeOptionIds: number[] | undefined;
  categoryAssignments?: readonly ListingCategoryAssignment[] | undefined;
  dayPrices: DayPrices | undefined;
  groupIds: number[] | undefined;
};

/** Extra checks that a caller with child edges adds to the same write. */
type ListingJoinOptions = {
  /** Whether the write's child edges exist, so the group judge can see them. */
  childEdgesPresent?: boolean | undefined;
  /** A package check that runs after the day-count prices land. */
  afterDayPrices?: (() => Promise<void>) | undefined;
};

export const prepareListingBaseJoins = (
  input: ListingInput,
): PreparedListingBaseJoins => ({
  attributeOptionIds: input.attributeOptionIds,
  categoryAssignments: input.categoryAssignments,
  dayPrices: input.dayPrices,
  groupIds: input.groupIds,
});

export const persistListingBaseJoins = async (
  tx: TxScope,
  listingId: number,
  value: PreparedListingBaseJoins,
  options: ListingJoinOptions = {},
): Promise<void> => {
  if (value.attributeOptionIds !== undefined) {
    // The check shares the transaction of the link write. An option deleted
    // between the request parse and this read cannot leave an orphan id
    // behind. The query is bounded to the submitted ids.
    const { unselectable } = await splitOptionIds(
      tx,
      "listing",
      value.attributeOptionIds,
    );
    refuseTheWriteOn(
      unselectable.length === 0
        ? null
        : "attribute_option_ids must name options that a listing can select",
    );
    await listingAttributeOptions.setIdsTx(
      tx,
      listingId,
      value.attributeOptionIds,
    );
  }
  if (value.categoryAssignments !== undefined) {
    const missing = await missingIdsInTableTx(
      tx,
      "categories",
      value.categoryAssignments.map((assignment) => assignment.categoryId),
    );
    refuseTheWriteOn(
      missing.length === 0
        ? null
        : "category_ids must name existing categories",
    );
    await setListingCategoriesTx(tx, listingId, value.categoryAssignments);
  }
  // The group set this write makes effective: the submitted set, or the links
  // this transaction already holds when the body omitted group_ids. An omitted
  // set writes nothing, because the diff against the same links is empty. The
  // links still need their judgment here. Another save can add a package or a
  // plan group between the parse-time read and this transaction. This write's
  // fields must not break those rules.
  const groupIds =
    value.groupIds ?? (await listingGroups.getIds(listingId, tx));
  await setListingGroupsTx(tx, listingId, groupIds, options.childEdgesPresent);
  await writeListingDayCounts(
    tx,
    listingId,
    value.dayPrices,
    options.afterDayPrices,
  );
};
