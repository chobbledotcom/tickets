/** Public category rows: linked groups and the direct listing links in order. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { type PagePart, pageRows, projectPageRows } from "#db/fill-together.ts";
import {
  decryptListingWithCount,
  listingReadsNeedPrimary,
} from "#db/listings/records.ts";
import {
  decodedListingRead,
  type ListingRecordRow,
  listingColumns,
} from "#db/listings/select.ts";
import { type Expr, equal, inQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, typedSql } from "#db/sql.ts";
import { mapParallel } from "#fp";
import type { Group, ListingWithCount } from "#types";

/** A category row is known by id, or by its hashed slug in the same batch. */
export type CategoryScope = number | { slugIndex: BlindIndex };

const categoryIdForSlug = (slugIndex: BlindIndex) =>
  from(tables.categories)
    .where({ slugIndex })
    .values((category) => category.id);

const categoryMatches = (categoryId: Expr<number>, scope: CategoryScope) =>
  typeof scope === "number"
    ? equal(categoryId, scope)
    : inQuery(categoryId, categoryIdForSlug(scope.slugIndex));

/* jscpd:ignore-start -- table-specific group-link query conditions */
/** The visible groups a category links, before the caller asks for rows or ids. */
export const visibleCategoryGroups = (scope: CategoryScope) =>
  from(tables.category_groups, { group: {} }).where((link) => [
    categoryMatches(link.categoryId, scope),
    equal(link.group.hidden, 0),
  ]);
/* jscpd:ignore-end */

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
