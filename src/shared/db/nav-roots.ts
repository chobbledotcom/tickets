import { cachedReadPart } from "#db/fill-together.ts";
import { readRows } from "#db/read.ts";
import { equal, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type TableName, tables } from "#db/select/tables.ts";
import type { RowsStatement } from "#db/sql.ts";
import { registerTableInvalidation } from "#shared/cache-registry.ts";
import { requestCache } from "#shared/request-cache.ts";

/** A partial menu must never fill the cache for a whole tree. */
const menuRows = <Row>(statement: RowsStatement<Row>, sources: TableName[]) => {
  const cache = requestCache(() => readRows(statement));
  registerTableInvalidation(sources, cache.invalidate);
  return {
    getAll: cache.getAll,
    part: () => cachedReadPart(statement, cache),
  };
};

// A child of a hidden page has no visible parent and stays at the top level.
const nestedPages = from(tables.site_page_items)
  .join("parent", tables.site_pages, (item) =>
    equal(item.parent.id, item.pageId),
  )
  .where({ itemType: "page" })
  .where((item) => equal(item.parent.hidden, 0))
  .values((item) => item.itemId);

export const rootPages = menuRows(
  from(tables.site_pages)
    .where({ hidden: 0 })
    .where((page) => notInQuery(page.id, nestedPages))
    .sortedBy("sortOrder", "id")
    .pick("name", "slug"),
  ["site_pages", "site_page_items"],
);

export const rootCategories = menuRows(
  from(tables.categories)
    .where({ parentCategoryId: null })
    .pick("id", "name", "slug", "sortOrder"),
  ["categories"],
);
