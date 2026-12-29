/** Public category rows: linked groups and the direct listing links in order. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { type PagePart, pageRows, projectPageRows } from "#db/fill-together.ts";
import { activeGroupListingIdsQuery } from "#db/groups/table.ts";
import {
  decryptListingWithCount,
  listingReadsNeedPrimary,
} from "#db/listings/records.ts";
import {
  decodedListingRead,
  type ListingRecordRow,
  listingColumns,
} from "#db/listings/select.ts";
import {
  type Expr,
  equal,
  inQuery,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { mapParallel } from "#fp";
import type { Group, ListingWithCount } from "#types";

/** A category row is identified by its hashed slug inside the page batch. */
export type CategoryScope = { readonly slugIndex: BlindIndex };

const categoryIdForSlug = (slugIndex: BlindIndex) =>
  from(tables.categories)
    .where({ slugIndex })
    .values((category) => category.id);

const categoryMatches = (categoryId: Expr<number>, scope: CategoryScope) =>
  inQuery(categoryId, categoryIdForSlug(scope.slugIndex));

/* jscpd:ignore-start -- table-specific group-link query conditions */
/** The visible groups a category links, before the caller asks for rows or ids. */
export const visibleCategoryGroups = (scope: CategoryScope) =>
  from(tables.category_groups, { group: {} }).where((link) => [
    categoryMatches(link.categoryId, scope),
    equal(link.group.hidden, 0),
  ]);
/* jscpd:ignore-end */

const categoryGroupIds = (packagesOnly: boolean) => (scope: CategoryScope) =>
  from(tables.category_groups)
    .as("categoryGroupLink")
    .where((link) => [
      categoryMatches(link.categoryId, scope),
      inQuery(
        link.groupId,
        from(tables.groups)
          .as("visibleCategoryGroup")
          .where((group) =>
            packagesOnly
              ? [equal(group.hidden, 0), equal(group.isPackage, 1)]
              : equal(group.hidden, 0),
          )
          .values((group) => group.id),
      ),
    ])
    .values((link) => link.groupId);

/** Ids of the visible groups a category links. */
export const visibleCategoryGroupIds = categoryGroupIds(false);

/** Ids of the visible package groups a category links. */
export const categoryPackageGroupIds = categoryGroupIds(true);

/** Ids of direct category listings and active members of its visible groups.
 * Hidden group members stay included for capacity and link checks. */
export const categoryListingIdsQuery = (
  scope: CategoryScope,
): ValuesStatement<number> => {
  const direct = from(tables.category_listings)
    .where((link) => categoryMatches(link.categoryId, scope))
    .values((link) => link.listingId);
  const inGroups = activeGroupListingIdsQuery(visibleCategoryGroupIds(scope));
  return typedSql<ValuesStatement<number>>(sql`${direct} UNION ${inGroups}`);
};

/** The category's visible groups, in the category's order. */
export const categoryGroupsPart = (scope: CategoryScope): PagePart<Group[]> =>
  pageRows(
    visibleCategoryGroups(scope)
      .orderBy((link) => [link.sortOrder, link.group.id])
      .select((link) => link.group),
  );

const categoryListingRows = (scope: CategoryScope) =>
  typedSql<RowsStatement<ListingRecordRow>>(
    decodedListingRead(
      from(tables.category_listings, { listing: {} })
        .where((link) => categoryMatches(link.categoryId, scope))
        .orderBy((link) => [link.sortOrder, link.listing.id])
        .columns(() => listingColumns()),
    ),
  );

/** The category's direct listing links, in the category's order. */
export const categoryListingsPart = (
  scope: CategoryScope,
): PagePart<ListingWithCount[]> =>
  projectPageRows(
    categoryListingRows(scope),
    mapParallel(decryptListingWithCount),
    listingReadsNeedPrimary,
  );
