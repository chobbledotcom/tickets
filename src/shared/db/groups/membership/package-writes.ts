/** The package half of a group write: every path that packages a group, sets
 *  its members, or assigns listings to it. Each path rechecks
 *  transaction-fresh state through the guards and fences here. */

import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import {
  type GroupListingSettings,
  groupListingSettingsError,
} from "#db/groups/homogeneity.ts";
import {
  type GroupState,
  groupStatesTx,
  type ListingState,
  listingStatesTx,
  memberCapErrorTx,
  packageMembersErrorTx,
  sitePlanMemberErrorTx,
  storedPlanMemberErrorTx,
  submittedMembersCapErrorTx,
} from "#db/groups/membership.ts";
import { hasPackageBookingsTx } from "#db/groups/package-display.ts";
import { membershipDiff } from "#db/groups/statements.ts";
import { listingGroups } from "#db/groups/table.ts";
import { setGroupPackageMembers } from "#db/groups.ts";
import { removeGroupPricesStatement } from "#db/listing-prices.ts";
import { records } from "#db/record-table.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import {
  refusingTheWriteOn,
  TransactionValidationError,
} from "#db/transaction.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { byId, compact, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { groupLeavingOrphanedAddOnError } from "#shared/add-on-reachability.ts";
import type { PackageMemberInput } from "#shared/records/group-fields.ts";

/** Rechecks every member after a group becomes a package or hides its members.
 *  A built-site plan can be no group's final member — ordinary or package —
 *  so that check runs before the package-only rules. With the stored pick
 *  counts kept (no members submitted), each stored member faces the pick-count
 *  judge at its stored count. A group that becomes a package keeps its
 *  members, and one whose minimum rose above its stored count must not
 *  become an unbookable package member. */
const packageGroupMembersErrorTx = async (
  tx: TxScope,
  groupId: number,
  judgeStoredQuantities: boolean,
): Promise<string | null> => {
  const state = await groupStateTx(tx, groupId);
  // The row write can lose a race to a delete; its normal read-back reports 404.
  if (!state) return null;
  const listings = await listingStatesTx(
    tx,
    state.members.map((listing) => listing.id),
  );
  if (judgeStoredQuantities) {
    const listingById = byId(listings);
    for (const member of state.members) {
      const quantityError = await memberCapErrorTx(
        requiredMapValue(listingById, member.id),
        member.quantity,
      );
      if (quantityError) return quantityError;
    }
  }
  return (
    (await sitePlanMemberErrorTx(listings)) ??
    packageMembersErrorTx(listings, state)
  );
};

/** Stops the containing write when its changed group no longer has valid package members. */
const requirePackageGroupMembersTx = refusingTheWriteOn(
  packageGroupMembersErrorTx,
);

/** Rechecks the sold-hidden invariant inside the write transaction: if the
 *  group was a hidden package and is being un-packaged, a checkout that
 *  committed between the request-level `soldHiddenPackageError` check and this
 *  write must roll back rather than reveal concealed member names. */
const requireNotSoldHiddenPackageTx = async (
  tx: TxScope,
  groupId: number,
  wasHiddenPackage: boolean,
  isPackaging: boolean,
): Promise<void> => {
  if (!wasHiddenPackage || isPackaging) return;
  if (await hasPackageBookingsTx(tx, groupId)) {
    throw new TransactionValidationError(t("error.sold_hidden_package"));
  }
};

export type PackageFlags = Pick<
  DecodedRowOf<"groups">,
  "hidePackageListings" | "isPackage"
>;

/** One group's member state inside a transaction, or undefined when the group
 *  row is gone. */
const groupStateTx = async (
  tx: TxScope,
  groupId: number,
): Promise<GroupState | undefined> =>
  (await groupStatesTx(tx, [groupId])).get(groupId);

/** A membership write's group state, or the refusal for a vanished group. */
const groupStateOrErrorTx = async (
  tx: TxScope,
  groupId: number,
): Promise<{ error: string } | { state: GroupState }> => {
  const state = await groupStateTx(tx, groupId);
  return state === undefined
    ? { error: t("error.selected_group_deleted") }
    : { state };
};

/** Reads only the flags that package write guards need. */
export const readPackageFlagsTxOrNull = async (
  tx: TxScope,
  id: number,
): Promise<PackageFlags | null> =>
  resultRows(
    await tx.execute(
      records.groups.byId(id).pick("isPackage", "hidePackageListings"),
    ),
  )[0] ?? null;

/** Runs both package guards in one call so every group write path applies the
 *  same transaction-local checks: package members stay valid, and a hidden
 *  package with sold tickets cannot be un-packaging. With the stored pick
 *  counts kept, the stored members also face the pick-count judge. */
const requirePackageGuardsTx = async (
  tx: TxScope,
  groupId: number,
  flags: PackageFlags | null,
  isPackaging: boolean,
  judgeStoredQuantities: boolean,
): Promise<void> => {
  await requirePackageGroupMembersTx(tx, groupId, judgeStoredQuantities);
  const wasHiddenPackage =
    flags?.isPackage === true && flags.hidePackageListings === true;
  await requireNotSoldHiddenPackageTx(
    tx,
    groupId,
    wasHiddenPackage,
    isPackaging,
  );
};

/** Guards a group write and replaces its package members in one call: every
 *  group write path applies the same sold-hidden check and the same "empty
 *  when un-packaging" rule, and no member's pick count can pass its cap.
 *  `flags` is the pre-update transaction snapshot. `members` is already
 *  resolved by the caller (parsed from a form or taken from the API input);
 *  pass `undefined` to leave existing overrides untouched. */
export const writePackageMembersTx = async (
  tx: TxScope,
  id: number,
  flags: PackageFlags | null,
  input: { isPackage?: boolean | undefined },
  members: PackageMemberInput[] | undefined,
): Promise<void> => {
  const isPackaging = input.isPackage !== false;
  if (members !== undefined && isPackaging) {
    const capError = await submittedMembersCapErrorTx(tx, id, members);
    if (capError) throw new TransactionValidationError(capError);
  }
  await requirePackageGuardsTx(
    tx,
    id,
    flags,
    isPackaging,
    members === undefined,
  );
  if (members !== undefined) {
    await setGroupPackageMembers(id, isPackaging ? members : [], tx);
  }
};

const groupListingAssignmentStatements = (
  listingIds: readonly number[],
  groupId: number,
) =>
  listingIds.map((listingId) =>
    insertInto(
      tables.group_listings,
      { groupId, listingId: listingId },
      {
        or: "IGNORE",
        when: records.listings.byId(listingId).exists(),
      },
    ),
  );

/** A membership write over one group: which listings, and the group they join
 * or leave. Returns the flash message when the write was refused, or null
 * when the membership changed. */
export type MembershipWrite = (
  listingIds: number[],
  groupId: number,
) => Promise<string | null>;

/** The deduplicated ids of one membership write. An empty selection returns
 * null: a write with nothing selected never opens a transaction. */
const selectedListingIds = (listingIds: number[]): number[] | null =>
  listingIds.length === 0 ? null : [...new Set(listingIds)];

/** Builds one membership write: nothing selected writes nothing, the ids are
 * deduplicated, and the write itself runs inside one transaction with the
 * guards and the fresh group check there. */
const membershipWrite =
  (
    write: (
      tx: TxScope,
      ids: number[],
      groupId: number,
    ) => Promise<string | null>,
  ) =>
  async (listingIds: number[], groupId: number): Promise<string | null> => {
    const ids = selectedListingIds(listingIds);
    if (ids === null) return null;
    return withTransaction((tx) => write(tx, ids, groupId));
  };

/** Adds listings after checking fresh group, listing, and edge state in one
 * write transaction. */
export const assignListingsToGroup: MembershipWrite = membershipWrite(
  async (tx, ids, groupId) => {
    const state = await groupStateTx(tx, groupId);
    if (!state) return t("error.selected_group_deleted");
    // Serialize reads: one statement is in flight at a time.
    const listings = await listingStatesTx(tx, ids);
    if (listings.length !== ids.length) {
      return t("error.selected_listing_deleted");
    }
    const error = await addListingsBatchError(tx, listings, state);
    if (error) return error;
    await tx.batch(groupListingAssignmentStatements(ids, groupId));
    return null;
  },
);

/** The refusal when listings leave one group and would orphan a child-scoped
 *  add-on. The group page runs it inside the transaction, so the reachability
 *  walk reads the memberships that transaction sees. */
const removeListingsErrorTx = async (
  tx: TxScope,
  { groupId, ids }: { groupId: number; ids: readonly number[] },
): Promise<string | null> => {
  const current = await listingGroups.getIdsByKeys(ids, tx);
  const leaving = new Map(
    ids.map((id) => [
      id,
      requiredMapValue(current, id).filter((group) => group !== groupId),
    ]),
  );
  return groupLeavingOrphanedAddOnError(leaving, tx);
};

/** The membership rows and package price overrides a removal drops. */
const removeListingsStatements = (ids: readonly number[], groupId: number) => [
  deleteFrom(tables.group_listings).where({
    groupId,
    listingId: ids,
  }),
  ...compact([removeGroupPricesStatement(ids, [groupId])]),
];

/** Removes listings from one group in one write transaction, with the
 * pair-shaped deletes the listing form's untick runs. One batch however many
 * members were chosen; a non-member is a no-op. */
export const removeListingsFromGroup: MembershipWrite = membershipWrite(
  async (tx, ids, groupId) => {
    // The removal judges no member rules, so the fresh group check reads the
    // group's existence alone — not the whole member list.
    const group = await tx.execute(
      sql`SELECT 1 FROM groups WHERE id = ${groupId} LIMIT 1`,
    );
    if (group.rows.length === 0) return t("error.selected_group_deleted");
    const orphanError = await removeListingsErrorTx(tx, { groupId, ids });
    if (orphanError) return orphanError;
    await tx.batch(removeListingsStatements(ids, groupId));
    return null;
  },
);

/** Every selected listing's state, or null when one selection names no row. */
const selectedListingStatesTx = async (
  tx: TxScope,
  selected: ReadonlySet<number>,
): Promise<ListingState[] | null> => {
  const states = await listingStatesTx(tx, [...selected]);
  return states.length === selected.size ? states : null;
};

/** The refusal for a membership set, judged after the members it drops are
 *  removed from the group's settings. */
const setMembershipErrorTx = async (
  tx: TxScope,
  groupId: number,
  state: GroupState,
  selected: ReadonlySet<number>,
  states: readonly ListingState[],
  removed: readonly number[],
  added: readonly number[],
): Promise<string | null> => {
  if (removed.length > 0) {
    const orphanError = await removeListingsErrorTx(tx, {
      groupId,
      ids: removed,
    });
    if (orphanError) return orphanError;
  }
  if (added.length === 0) return null;
  const listingsById = byId(states);
  const finalState = {
    ...state,
    members: state.members.filter((member) => selected.has(member.id)),
  };
  return addListingsBatchError(
    tx,
    added.map((id) => requiredMapValue(listingsById, id)),
    finalState,
  );
};

/** Replaces one group's whole member set in one transaction. A listing in the
 *  selection stays or joins; a member outside it leaves. The add checks judge
 *  the final member set, so one save can remove a clashing member and add a
 *  listing that only fits without it. */
export const setGroupListings = async (
  listingIds: readonly number[],
  groupId: number,
): Promise<string | null> => {
  const selected = new Set(listingIds);
  return withTransaction(async (tx) => {
    const groupState = await groupStateOrErrorTx(tx, groupId);
    if ("error" in groupState) return groupState.error;
    const state = groupState.state;
    const current = new Set(state.members.map((member) => member.id));
    const { added, removed } = membershipDiff(current, selected);
    // Read every selected listing before any write, so a deleted listing
    // refuses the save rather than silently shrinking the set.
    const states = await selectedListingStatesTx(tx, selected);
    if (states === null) return t("error.selected_listing_deleted");
    const error = await setMembershipErrorTx(
      tx,
      groupId,
      state,
      selected,
      states,
      removed,
      added,
    );
    if (error) return error;
    const statements = [
      ...(removed.length > 0 ? removeListingsStatements(removed, groupId) : []),
      ...groupListingAssignmentStatements(added, groupId),
    ];
    if (statements.length > 0) await tx.batch(statements);
    return null;
  });
};

/** The rejection reasons for one add-listings batch: a built-site plan joins
 *  no group (ordinary or package), a stored plan member holds every joiner
 *  out, every joiner must match the group's settings, and package rules hold
 *  for every joiner. */
const addListingsBatchError = async (
  tx: TxScope,
  listings: readonly ListingState[],
  state: GroupState,
): Promise<string | null> => {
  const sitePlanError = await sitePlanMemberErrorTx(listings);
  if (sitePlanError) return sitePlanError;
  const storedPlanError = await storedPlanMemberErrorTx(tx, [state]);
  if (storedPlanError) return storedPlanError;
  const siblings: GroupListingSettings[] = [...state.members];
  for (const checked of listings) {
    const typeError = groupListingSettingsError(siblings, checked);
    if (typeError) return typeError;
    siblings.push(checked);
  }
  const packageError = await packageMembersErrorTx(listings, state);
  if (packageError) return packageError;
  if (!state.isPackage) return null;
  // A package join grants the default pick count of one. A listing whose
  // minimum sits above one can never be booked inside the bundle, so the
  // join refuses it like any other pick-count refusal. A listing that is
  // already a member keeps its stored pick count, which the original write
  // already judged.
  const storedQuantity = new Map(
    state.members.map((member) => [member.id, member.quantity]),
  );
  for (const listing of listings) {
    const joinError = await memberCapErrorTx(
      listing,
      storedQuantity.get(listing.id) ?? 1,
    );
    if (joinError) return joinError;
  }
  return null;
};
