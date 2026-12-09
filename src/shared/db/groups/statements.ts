// effects: pure
/**
 * Pure SQL statement builders and package-member projections for groups.
 */

import type { BlindIndex } from "#crypto/sealed.ts";
import { PRICE_TYPE_GROUP, PRICE_TYPE_GROUP_DAY } from "#db/price-types.ts";
import {
  type Expr,
  equal,
  inQuery,
  valued,
  when,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlLiteral } from "#db/sql.ts";
import { deleteFrom, insertInto, insertingAll, update } from "#db/write.ts";
import type { PackageMemberInput } from "#shared/records/group-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import type { GroupListing } from "#types";

/** Flat override, quantity, and per-day override maps for a package group. */
export interface PackagePrices {
  dayPrices: Map<number, Map<number, number>>;
  prices: Map<number, number>;
  quantities: Map<number, number>;
}

/** A package group's pricing maps paired with its underlying membership rows. */
export interface PackageMemberPricing extends PackagePrices {
  rows: GroupListing[];
}

/** Project package membership rows into override price and quantity maps. */
export const packageMemberMaps = (
  rows: readonly GroupListing[],
): { prices: Map<number, number>; quantities: Map<number, number> } => ({
  prices: new Map(
    rows.flatMap((row) =>
      row.packagePrice === null
        ? []
        : [[row.listingId, row.packagePrice] as const],
    ),
  ),
  quantities: new Map(rows.map((row) => [row.listingId, row.quantity])),
});

const idOfSlug = (
  table: typeof tables.groups | typeof tables.listings,
  slugIndex: BlindIndex,
): Expr<number> =>
  valued(
    from(table)
      .where((row) => equal(row.slugIndex, slugIndex))
      .scalar((row) => row.id),
  );

/** Build a group_listings INSERT resolving cloned group and listing by slug. */
export const cloneGroupMembershipStatement = (member: {
  groupSlugIndex: BlindIndex;
  listingSlugIndex: BlindIndex;
  quantity: number;
}): SqlStatement =>
  insertInto(tables.group_listings, {
    groupId: idOfSlug(tables.groups, member.groupSlugIndex),
    listingId: idOfSlug(tables.listings, member.listingSlugIndex),
    quantity: member.quantity,
  });

/** The ids one membership set adds and removes to become another. */
export const membershipDiff = (
  current: ReadonlySet<number>,
  desired: ReadonlySet<number>,
): { added: number[]; removed: number[] } => ({
  added: [...desired].filter((id) => !current.has(id)),
  removed: [...current].filter((id) => !desired.has(id)),
});

/** Build DELETE and INSERT statements to sync a listing's group memberships. */
export const listingGroupDiffStatements = (
  listingId: number,
  current: Set<number>,
  desired: Set<number>,
  removePrices: (
    listingIds: number[],
    groupIds: number[],
  ) => SqlStatement | null,
): SqlStatement[] => {
  const { added: toAdd, removed: toRemove } = membershipDiff(current, desired);
  return [
    ...(toRemove.length > 0
      ? [
          deleteFrom(tables.group_listings).where({
            groupId: toRemove,
            listingId,
          }),
          requireValue(
            removePrices([listingId], toRemove),
            "price removal statement is missing for removed groups",
          ),
        ]
      : []),
    ...insertingAll(
      tables.group_listings,
      toAdd.map((groupId) => ({ groupId, listingId })),
      { or: "IGNORE" },
    ),
  ];
};

/** Correlated subquery reading a member's flat package price override. */
export const groupFlatPriceSubquery = (
  groupIdExpr: SqlStatement,
): SqlStatement =>
  sql`(SELECT listingPrice.unit_price FROM listing_prices AS listingPrice
      WHERE listingPrice.listing_id = groupListing.listing_id
        AND listingPrice.price_type = ${sqlLiteral(PRICE_TYPE_GROUP)}
        AND listingPrice.price_id = CAST(${groupIdExpr} AS TEXT)) AS packagePrice`;

/** Build the UPDATE copying a source listing's per-package quantities to a clone. */
export const copyPackageOverridesStatement = (
  sourceListingId: number,
  newListingId: number,
): SqlStatement => {
  const sourceMemberships = () =>
    from(tables.group_listings)
      .as("sourceMembership")
      .where({ listingId: sourceListingId });
  return update(tables.group_listings, (clone) => ({
    quantity: valued<number>(
      sourceMemberships()
        .where((source) => equal(source.groupId, clone.groupId))
        .scalar((source) => source.quantity),
    ),
  })).where((clone) => [
    equal(clone.listingId, newListingId),
    inQuery(
      clone.groupId,
      sourceMemberships().values((source) => source.groupId),
    ),
    inQuery(
      clone.groupId,
      from(tables.groups)
        .where({ isPackage: 1 })
        .values((group) => group.id),
    ),
  ]);
};

/** Build the INSERT copying flat and per-day package prices to a cloned listing. */
export const copyPackagePricesStatement = (
  sourceListingId: number,
  newListingId: number,
): SqlStatement =>
  sql`INSERT INTO listing_prices (listing_id, price_type, price_id, unit_price)
        SELECT ${newListingId}, sourcePrice.price_type, sourcePrice.price_id, sourcePrice.unit_price
          FROM listing_prices AS sourcePrice
         WHERE sourcePrice.listing_id = ${sourceListingId}
           AND sourcePrice.price_type IN (${PRICE_TYPE_GROUP}, ${PRICE_TYPE_GROUP_DAY})
            AND EXISTS (
              SELECT 1 FROM group_listings AS groupListing
               WHERE groupListing.listing_id = ${newListingId}
                 AND ((sourcePrice.price_type = ${PRICE_TYPE_GROUP}
                         AND sourcePrice.price_id = CAST(groupListing.group_id AS TEXT))
                   OR (sourcePrice.price_type = ${PRICE_TYPE_GROUP_DAY}
                         AND sourcePrice.price_id LIKE (groupListing.group_id || '/%')))
            )`;

/** Reset every member of `groupId` to the default quantity of 1. */
export const clearMembersStatement = (groupId: number): SqlStatement =>
  update(tables.group_listings, { quantity: 1 }).where({ groupId });

/** Build one CASE UPDATE setting each valid member's package quantity. */
export const memberQuantityStatement = (
  groupId: number,
  valid: PackageMemberInput[],
): SqlStatement =>
  update(tables.group_listings, (member) => ({
    quantity: when(
      valid.map(({ listingId, quantity }) => [
        equal(member.listingId, listingId),
        quantity ?? 1,
      ]),
      1,
    ),
  })).where({ groupId });

/** Keep submitted members that belong to `currentIds`, deduplicating by id. */
export const validMembers = (
  members: PackageMemberInput[],
  currentIds: Set<number>,
): PackageMemberInput[] => [
  ...new Map(
    members
      .filter((m) => currentIds.has(m.listingId))
      .map((m) => [m.listingId, m] as const),
  ).values(),
];

/** Build the UPDATE setting `active` on every listing belonging to `groupId`. */
export const setGroupListingsActiveStatement = (
  groupId: number,
  active: boolean,
): SqlStatement =>
  update(tables.listings, { active: active ? 1 : 0 }).where((listing) =>
    inQuery(
      listing.id,
      from(tables.group_listings)
        .where({ groupId })
        .values((member) => member.listingId),
    ),
  );
