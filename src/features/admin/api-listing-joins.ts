/**
 * Related listing-data preparation and persistence for the admin API write
 * path. Group links and day prices are written before child edges are
 * checked. All three commit atomically with the listing row.
 */

import { listingAttributeOptions, splitOptionIds } from "#db/attributes.ts";
import { setListingCategoriesTx } from "#db/categories.ts";
import type { TxScope } from "#db/client.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  anyHiddenPackageGroup,
  anyListingInPackageGroup,
  setListingGroupsTx,
} from "#db/groups.ts";
import {
  requireListingChildrenPackageCheck,
  setListingChildrenWithPackageCheckTx,
} from "#db/listing-parents.ts";
import { writeListingDayCounts } from "#db/listing-prices.ts";
import { missingIdsInTableTx, refuseTheWriteOn } from "#db/transaction.ts";
import { listingInputToEdge } from "#shared/listing-edge.ts";
import {
  hasChildEdges,
  packageChildEdgeConflict,
  packageChildEdgeError,
} from "#shared/package-membership.ts";
import type {
  ListingCategoryAssignment,
  ListingInput,
} from "#shared/records/listing-fields.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { DayPrices, ListingWithCount } from "#types";
import { validateChildEdges } from "./listings-parents.ts";

/** A placeholder id for a not-yet-created parent. Listing ids are positive
 * autoincrement, so no real listing (and so no real edge) can reference this.
 * The pre-create child-edge validation then behaves exactly as for a parent
 * that does not exist yet. */
const UNCREATED_PARENT_ID = Number.MIN_SAFE_INTEGER;

/** The prepared child-edge write: `null` = leave existing edges untouched
 * (field omitted / feature off). An array = replace the parent's edges with
 * these cleaned ids. */
type PreparedChildEdges = number[] | null;

/** A listing write's related data, prepared before the row write so it commits
 * in the same transaction. */
export type PreparedListingJoins = {
  attributeOptionIds: number[] | undefined;
  categoryAssignments?: readonly ListingCategoryAssignment[] | undefined;
  childEdges: PreparedChildEdges;
  dayPrices: DayPrices | undefined;
  groupIds: number[] | undefined;
};

/** The listing joins a page save or API write carries, without child edges:
 *  group memberships, day prices, and attribute options from the input. The
 *  page form has no child or attribute fields. The JSON API adds child edges
 *  through {@link prepareChildEdges} when its body carries them. */
export const prepareListingJoins = (
  input: ListingInput,
): PreparedListingJoins => ({
  attributeOptionIds: input.attributeOptionIds,
  categoryAssignments: input.categoryAssignments,
  childEdges: null,
  dayPrices: input.dayPrices,
  groupIds: input.groupIds,
});

/**
 * Validate a write's `child_listing_ids` against the parent BEFORE the row is
 * written, for atomicity. A rejected edge returns an error Result and skips
 * the whole write, so no partial row create/rename remains.
 *
 * The parent {@link EdgeListing} comes from the parsed input via
 * {@link listingInputToEdge}. `bodyToUpdateInput` folds in the existing
 * defaults, so the *fully merged* ListingInput fields are the authoritative
 * post-save values. On create a placeholder id stands in for the missing row.
 * A `null` value means the field is omitted or the parents feature is off.
 */
export const prepareChildEdges = async (
  submittedIds: readonly number[] | undefined,
  input: ListingInput,
  existing: ListingWithCount | null,
): Promise<Result<number[] | null>> => {
  if (submittedIds === undefined) return okResult(null);
  const inputGroupIds = input.wouldBeGroupIds ?? input.groupIds ?? [];
  const packageConflict = await packageChildEdgeConflict(
    submittedIds,
    () => anyHiddenPackageGroup(inputGroupIds),
    () => anyListingInPackageGroup(submittedIds),
  );
  if (packageConflict) {
    return errorResult(packageChildEdgeError(packageConflict));
  }
  // Resolve add-on reachability against the POST-SAVE listing set. Apply the
  // submitted `group_id` to the parent in an in-memory listing set. A parent
  // that joins a child's group-scoped add-on group is then judged by its
  // future group, not the live table that ignores `group_id`.
  // On create the row does not exist yet. The future group still applies
  // to the placeholder id (no live group membership to mislead the check).
  const parentId = existing === null ? UNCREATED_PARENT_ID : existing.id;
  const result = await validateChildEdges(
    listingInputToEdge(input, parentId),
    submittedIds,
    { wouldBeGroupIds: inputGroupIds },
  );
  return result.ok ? okResult(result.childIds) : errorResult(result.error);
};

/** Write groups and prices before validating child edges against their current
 * transaction-local state. */
export const persistListingJoins = async (
  tx: TxScope,
  listingId: number,
  value: PreparedListingJoins,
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
  // this transaction already holds when the body omitted group_ids. An
  // omitted set writes nothing, because the diff against the same links is
  // empty. The links still need their judgment here. Another save can add a
  // package or a plan group between the parse-time read and this
  // transaction. This write's fields must not break those rules.
  const groupIds =
    value.groupIds ?? (await listingGroups.getIds(listingId, tx));
  await setListingGroupsTx(
    tx,
    listingId,
    groupIds,
    value.childEdges === null ? undefined : hasChildEdges(value.childEdges),
  );
  const childEdges = value.childEdges;
  await writeListingDayCounts(
    tx,
    listingId,
    value.dayPrices,
    childEdges === null
      ? undefined
      : async () =>
          requireListingChildrenPackageCheck(
            await setListingChildrenWithPackageCheckTx(
              tx,
              listingId,
              childEdges,
            ),
          ),
  );
};
