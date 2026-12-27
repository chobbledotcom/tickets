/**
 * Groups table operations
 */

import * as v from "valibot";
import type { BlindIndex } from "#crypto/sealed.ts";
import { execute, executeBatch, type TxScope } from "#db/client.ts";
import {
  combinePageParts,
  pageRows,
  projectPageRows,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import { validateListingGroupMembershipTx } from "#db/groups/membership.ts";
import {
  clearMembersStatement,
  groupFlatPriceSubquery,
  listingGroupDiffStatements,
  memberQuantityStatement,
  type PackageMemberPricing,
  packageMemberMaps,
  setGroupListingsActiveStatement,
  validMembers,
} from "#db/groups/statements.ts";
import {
  groupListings,
  groupMemberships,
  listingGroups,
} from "#db/groups/table.ts";
import { linkIdsOf } from "#db/listing-parents.ts";
import {
  groupDayPriceStatements,
  groupDayPricesByGroupPart,
  groupFlatPriceStatements,
  removeGroupPricesStatement,
} from "#db/listing-prices.ts";
import {
  decryptListingWithCount,
  listingReadsNeedPrimary,
} from "#db/listings/records.ts";
import {
  LISTING_ORDER_SQL,
  type ListingRecordRow,
  type ListingWhere,
  listingReader,
} from "#db/listings/select.ts";
import { executeOn } from "#db/on-tx.ts";
import { readExists, readRows } from "#db/read.ts";
import {
  allRowsById,
  type NewRecord,
  newRecordOf,
  orderedNameRows,
} from "#db/record-table.ts";
import {
  among,
  equal,
  hasIdsToRead,
  type IdFilter,
  idFilterSql,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { generateUniqueEntitySlug, slugTakenIn } from "#db/slug-registry.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  typedSql,
} from "#db/sql.ts";
import { sluggedRowCache } from "#db/table-cache.ts";
import { TransactionValidationError } from "#db/transaction.ts";
import {
  type CategoryScope,
  visibleCategoryGroups,
} from "#features/categories/catalog-db.ts";
import {
  byId,
  fieldById,
  flatMap,
  mapNotNullish,
  mapParallel,
  requiredMapValue,
} from "#fp";
import { groupToMapForKeys, loadByUniqueIds } from "#shared/fp-records.ts";
import { packageMemberError } from "#shared/package-membership.ts";
import {
  GROUP_FIELDS,
  type GroupInput,
  type PackageMemberInput,
} from "#shared/records/group-fields.ts";
import type { SlugWithIndex } from "#shared/slug.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { defineStoredJson } from "#shared/validation/stored-json.ts";
import type { Group, GroupListing, ListingWithCount } from "#types";

const groupIdsJson = defineStoredJson(v.array(integerAtLeast(1)));

/** Every group, keyed by id and by slug index. */
export const groups = sluggedRowCache(tables.groups, () =>
  allRowsById(tables.groups),
);

/** All groups in id order for a public batch. */
export const allGroupRowsPart = () =>
  pageRows(
    from(tables.groups).sortedBy("id").everyColumn(),
    groups.needsPrimary,
  );

/** Store a complete fresh group read in the request cache. */
export const primeGroupsCache = (rows: Group[]): void => groups.prime(rows);

/** The values of a new group from the form input. */
export const newGroupValues: (input: GroupInput) => NewRecord<"groups"> =
  newRecordOf(tables.groups, GROUP_FIELDS);

/** Every group keyed by id from the request-cached set. */
export const getGroupsById = async (): Promise<Map<number, Group>> =>
  byId(await groups.getAll());

/** The id and name that an admin form needs for each group. */
const groupChoices = orderedNameRows(from(tables.groups));
export const groupChoicesPart = () =>
  pageRows(groupChoices, groups.needsPrimary);

export const groupNamesPart = () =>
  projectPart(groupChoicesPart(), (rows) => fieldById("name")(rows));

/** Read groups by id straight from the table. */
export const getGroupsByIds = (
  ids: readonly number[],
): Promise<Map<number, Group>> =>
  loadByUniqueIds(ids, async (uniqueIds) =>
    byId(
      await readRows(
        from(tables.groups).where({ id: uniqueIds }).everyColumn(),
      ),
    ),
  );

/** Read groups by id, preserving the caller's id order. */
export const getGroupsInOrder = async (
  ids: readonly number[],
): Promise<Group[]> => {
  const byId = await getGroupsByIds(ids);
  return mapNotNullish((id: number) => byId.get(id))(ids);
};

/** Read one stored group by id, or null when missing. */
export const getGroupById = async (id: number): Promise<Group | null> =>
  (await getGroupsByIds([id])).get(id) ?? null;

/** One stored group row for a page batch, or null when no group has this id. */
export const groupRowPart = (id: number) =>
  projectPageRows(
    from(tables.groups)
      .where({ id: [id] })
      .everyColumn(),
    ([row]) => row ?? null,
  );

/** Get a single group by slug_index from cache. */
export const getGroupBySlugIndex = (slugIndex: string): Promise<Group | null> =>
  groups.getByKey(slugIndex);

/** Check whether a group slug is already in use across listings and groups. */
export const isGroupSlugTaken = slugTakenIn("groups");

/** Generate a unique group slug, retrying on collision. */
export const generateUniqueGroupSlug = (): Promise<SlugWithIndex<BlindIndex>> =>
  generateUniqueEntitySlug(isGroupSlugTaken);

type GroupListingRow = ListingRecordRow & { group_ids: string };

const groupListingStatement = (where: ListingWhere) =>
  typedSql<RowsStatement<GroupListingRow>>(
    listingReader.statement({ order: "created_desc", where }),
  );

const groupListingRows = (groupIds: readonly number[], activeOnly: boolean) =>
  groupListingStatement({ activeOnly, inGroups: [...groupIds] });

const memberPolicies = [groupListings.needsPrimary, listingReadsNeedPrimary];

export const groupMembersNeedPrimary = () =>
  memberPolicies.some((check) => check());

/** A single group's pages need no index of members by group. */
export const groupListingsPart = (groupId: number) =>
  projectPageRows(
    groupListingRows([groupId], false),
    mapParallel(decryptListingWithCount),
    groupMembersNeedPrimary,
  );

export type ListingGroups = { groupIds: number[]; member: ListingWithCount };

/** Both catalogue links and the scoped member query keep the listing order. */
export const indexGroupMembers = (
  groupIds: readonly number[],
  listingsWithGroups: ListingGroups[],
) => {
  const entries: Array<readonly [number, ListingWithCount]> = flatMap(
    ({ groupIds, member }: ListingGroups) =>
      groupIds.map((groupId) => [groupId, member] as const),
  )(listingsWithGroups);
  return groupToMapForKeys(
    groupIds,
    ([groupId]: readonly [number, ListingWithCount]) => groupId,
    ([, member]) => member,
  )(entries);
};

const openGroupMembers = mapParallel(
  async (row: GroupListingRow): Promise<ListingGroups> => ({
    groupIds: groupIdsJson.read(
      row.group_ids,
      `group_listings.group_ids for listing ${row.id}`,
    ),
    member: await decryptListingWithCount(row),
  }),
);

/** A shared member needs one decryption, even when several groups include it. */
export const listingsByGroupPart = (
  groupIds: readonly number[],
  activeOnly: boolean,
) =>
  projectPageRows(
    groupIds.length ? groupListingRows(groupIds, activeOnly) : null,
    async (rows) => {
      const opened = await openGroupMembers(rows);
      listingGroups.primeLinks(
        new Map(opened.map(({ groupIds, member }) => [member.id, groupIds])),
      );
      return indexGroupMembers(groupIds, opened);
    },
    groupMembersNeedPrimary,
  );

/** Active members of the groups a query selects, with their group links. */
export const activeGroupMembersPart = (
  groupIdsQuery: ValuesStatement<number>,
) =>
  projectPageRows(
    groupListingStatement({ activeOnly: true, inGroupIdsQuery: groupIdsQuery }),
    openGroupMembers,
    groupMembersNeedPrimary,
  );

/** Active members of the category's visible groups, with their group links. */
export const categoryGroupListingsPart = (scope: CategoryScope) =>
  activeGroupMembersPart(
    visibleCategoryGroups(scope).values((link) => link.groupId),
  );

export const getListingsByGroupIds = (
  groupIds: readonly number[],
  activeOnly = false,
) => readPart(listingsByGroupPart(groupIds, activeOnly));

/** Load one group's members with attendee counts, including inactive rows. */
export const getListingsByGroupId = async (
  groupId: number,
): Promise<ListingWithCount[]> =>
  requiredMapValue(await getListingsByGroupIds([groupId], false), groupId);

type AnyOf = (ids: readonly number[]) => Promise<boolean>;

/** True when any of `groupIds` names a hidden package group. */
export const anyHiddenPackageGroup: AnyOf = (groupIds) =>
  readExists(
    from(tables.groups).where({
      hidePackageListings: 1,
      id: groupIds,
      isPackage: 1,
    }),
  );

/** True when any of `listingIds` belongs to a package group. */
export const anyListingInPackageGroup: AnyOf = (listingIds) =>
  readExists(
    groupMemberships((member) => [
      among(member.listingId, listingIds),
      equal(member.group.isPackage, 1),
    ]),
  );

/** Return the first package membership error across `listings`, or null. */
export const packageMembersError = async (
  listings: readonly { id: number; canPayMore: boolean; name: string }[],
  hideListings: boolean | undefined,
): Promise<string | null> => {
  const listingIds = listings.map((listing) => listing.id);
  const {
    childIdsByParent: childrenByParent,
    parentIdsByChild: parentsByChild,
  } = await linkIdsOf(listingIds);
  const blocked = mapNotNullish((listing: (typeof listings)[number]) =>
    packageMemberError(
      listing,
      {
        childIds: requiredMapValue(childrenByParent, listing.id),
        parentIds: requiredMapValue(parentsByChild, listing.id),
      },
      hideListings,
    ),
  )(listings);
  return blocked[0] ?? null;
};

const applyListingGroupDiff = async (
  listingId: number,
  groupIds: number[],
  tx?: TxScope,
): Promise<void> => {
  const statements = listingGroupDiffStatements(
    listingId,
    new Set(await listingGroups.getIds(listingId, tx)),
    new Set(groupIds),
    removeGroupPricesStatement,
  );
  if (statements.length === 0) return;
  if (tx === undefined) await executeBatch(statements);
  else for (const statement of statements) await tx.execute(statement);
};

type SetListingGroups = (
  listingId: number,
  groupIds: number[],
) => Promise<void>;

/** Replace a listing's whole group set in its own batch. */
export const setListingGroups: SetListingGroups = (listingId, groupIds) =>
  applyListingGroupDiff(listingId, groupIds);

/** Replace a listing's group memberships inside an open write transaction. */
export const setListingGroupsTx = async (
  tx: TxScope,
  listingId: number,
  groupIds: number[],
  hasChildren?: boolean,
): Promise<void> => {
  const validation = await validateListingGroupMembershipTx(tx)(
    listingId,
    groupIds,
    hasChildren,
  );
  if (validation.listingMissing) return;
  if (validation.error) throw new TransactionValidationError(validation.error);
  await applyListingGroupDiff(listingId, groupIds, tx);
};

/** Remove every listing from a group and clear its package price overrides. */
export const resetGroupListings = async (groupId: number): Promise<void> => {
  await groupListings.removeAll(groupId);
  for (const stmt of [
    ...groupFlatPriceStatements(groupId, []),
    ...groupDayPriceStatements(groupId, []),
  ]) {
    await execute(stmt);
  }
};

/** Read every membership row for one group with its package price override. */
export const getGroupPackagePrices = async (
  groupId: number,
): Promise<GroupListing[]> =>
  (await getGroupPackagePricesByGroupIds([groupId])).get(groupId) ?? [];

const memberPrices = (scope: SqlStatement) =>
  typedSql<RowsStatement<GroupListing>>(
    sql`SELECT groupListing.group_id AS groupId, groupListing.listing_id AS listingId,
            ${groupFlatPriceSubquery(sql`groupListing.group_id`)},
            groupListing.quantity
       FROM group_listings AS groupListing ${scope}`,
  );

export const groupPackagePriceRows = (groupIds: IdFilter) =>
  memberPrices(sql`WHERE groupListing.group_id IN (${idFilterSql(groupIds)})
   ORDER BY groupListing.listing_id ASC`);

/** Keep empty packages for the labels of old lines. Members include inactive
 * listings and follow the same order as the rest of the form. */
export const packagePathsPart = () =>
  combinePageParts(
    {
      members: pageRows(
        memberPrices(sql`
        JOIN groups AS groupRow ON groupRow.id = groupListing.group_id
        JOIN listings AS listing ON listing.id = groupListing.listing_id
       WHERE groupRow.is_package = 1
       ORDER BY ${LISTING_ORDER_SQL.created_desc}`),
      ),
      packages: pageRows(
        orderedNameRows(from(tables.groups).where({ isPackage: 1 })),
      ),
    },
    ({ packages, members }) => {
      const byGroup = Map.groupBy(members, (member) => member.groupId);
      return packages.map(({ id, name }) => {
        const rows = byGroup.get(id) ?? [];
        return {
          groupId: id,
          memberListingIds: rows.map((row) => row.listingId),
          memberPrices: packageMemberMaps(rows).prices,
          packageName: name,
        };
      });
    },
  );

/** Package checks and order quantities use the same membership rows. */
export const groupPackagePricesPart = (groupIds: IdFilter) =>
  projectPageRows(
    hasIdsToRead(groupIds) ? groupPackagePriceRows(groupIds) : null,
    (rows) => Map.groupBy(rows, (row) => row.groupId),
  );

export const getGroupPackagePricesByGroupIds = (groupIds: number[]) =>
  readPart(groupPackagePricesPart(groupIds));

/** The membership rows include inactive listings. A partial package cannot sell. */
export const packageMemberPricingPart = (groupIds: readonly number[]) =>
  combinePageParts(
    {
      dayPricesByGroup: groupDayPricesByGroupPart(groupIds),
      rowsByGroup: groupPackagePricesPart(groupIds),
    },
    ({ rowsByGroup, dayPricesByGroup }) =>
      new Map<number, PackageMemberPricing>(
        groupIds.map((groupId) => {
          const rows = rowsByGroup.get(groupId) ?? [];
          return [
            groupId,
            {
              ...packageMemberMaps(rows),
              dayPrices: requiredMapValue(dayPricesByGroup, groupId),
              rows,
            },
          ];
        }),
      ),
  );

export const loadPackageMemberPricingByGroupIds = (groupIds: number[]) =>
  readPart(packageMemberPricingPart(groupIds));

const applyPackageMembers = async (
  groupId: number,
  members: PackageMemberInput[],
  readCurrentIds: () => Promise<Set<number>>,
  run: (stmt: SqlStatement) => Promise<unknown>,
): Promise<void> => {
  const applyMembers = async (
    quantityStmt: SqlStatement,
    priceMembers: PackageMemberInput[],
  ): Promise<void> => {
    await run(quantityStmt);
    for (const stmt of groupFlatPriceStatements(groupId, priceMembers)) {
      await run(stmt);
    }
    for (const stmt of groupDayPriceStatements(groupId, priceMembers)) {
      await run(stmt);
    }
  };
  if (members.length === 0) {
    await applyMembers(clearMembersStatement(groupId), []);
    return;
  }
  const valid = validMembers(members, await readCurrentIds());
  if (valid.length === 0) return;
  await applyMembers(memberQuantityStatement(groupId, valid), valid);
};

/** Set a group's package member quantities and price overrides. */
export const setGroupPackageMembers = (
  groupId: number,
  members: PackageMemberInput[],
  tx?: TxScope,
): Promise<void> =>
  applyPackageMembers(
    groupId,
    members,
    async () => new Set(await groupListings.getIds(groupId, tx)),
    (stmt) => executeOn(stmt, tx),
  );

/** Set the `active` flag on every listing in `groupId`, returning affected rows. */
export const setGroupListingsActive = async (
  groupId: number,
  active: boolean,
  tx?: TxScope,
): Promise<number> =>
  (await executeOn(setGroupListingsActiveStatement(groupId, active), tx))
    .rowsAffected;
