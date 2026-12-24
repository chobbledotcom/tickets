/** Public category rows: linked groups and the direct listing links in order. */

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
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, typedSql } from "#db/sql.ts";
import { mapParallel } from "#fp";
import type { Group, ListingWithCount } from "#types";

/** The visible groups a category links, before the caller asks for rows or ids. */
export const visibleCategoryGroups = (categoryId: number) =>
  from(tables.category_groups, { group: {} }).where((link) => [
    equal(link.categoryId, categoryId),
    equal(link.group.hidden, 0),
  ]);

/** The category's visible groups, in the category's order. */
export const categoryGroupsPart = (categoryId: number): PagePart<Group[]> =>
  pageRows(
    visibleCategoryGroups(categoryId)
      .orderBy((link) => [link.sortOrder, link.group.id])
      .select((link) => link.group),
  );

const categoryListingRows = (categoryId: number) =>
  typedSql<RowsStatement<ListingRecordRow>>(
    decodedListingRead(
      from(tables.category_listings, { listing: {} })
        .where((link) => equal(link.categoryId, categoryId))
        .orderBy((link) => [link.sortOrder, link.listing.id])
        .columns(() => listingColumns()),
    ),
  );

/** The category's direct listing links, in the category's order. */
export const categoryListingsPart = (
  categoryId: number,
): PagePart<ListingWithCount[]> =>
  projectPageRows(
    categoryListingRows(categoryId),
    mapParallel(decryptListingWithCount),
    listingReadsNeedPrimary,
  );
