/** Active listing ids as a same-batch subquery. */

import { literal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";

export const activeListingIdsQuery = () =>
  from(tables.listings)
    .as("activeCatalogListing")
    .where({ active: literal(1) })
    .values((listing) => listing.id);
