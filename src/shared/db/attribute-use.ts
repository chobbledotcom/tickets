/** Read which records (listings, stock items, or stock locations) selected
 *  options of one attribute, for the attribute detail and option edit pages. */

import type { AttributeTargetKind } from "#db/attributes/target.ts";
import { queryAll } from "#db/client.ts";
import type { ListingOption } from "#db/listings/catalog.ts";
import { pickedColumns } from "#db/picked-columns.ts";
import { tableNode } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { groupToMap, mapParallel, sort, uniqueBy } from "#fp";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
  type StockItemStatus,
  type StockLocationStatus,
} from "#shared/stock/machines.ts";

const OPTION_LINK = tableNode(
  tables.attribute_option_links,
  "attributeOptionLink",
);

type AttributeUseRow = {
  readonly active: boolean;
  readonly id: number;
  readonly name: string;
  readonly option_id: number;
};

export type AttributeKindUse = {
  readonly idsByOption: Map<number, number[]>;
  readonly kind: AttributeTargetKind;
  readonly records: ListingOption[];
};

/** Run one target-kind attribute usage query and map its rows to the shared shape. */
const queryTargetUse = async <RawRow>(
  attributeId: number,
  kind: AttributeTargetKind,
  cols: {
    readonly decoded: (stmt: SqlStatement) => SqlStatement;
    readonly list: SqlStatement;
  },
  joinSql: SqlStatement,
  mapRow: (row: RawRow) => AttributeUseRow,
): Promise<AttributeUseRow[]> => {
  const rows = await queryAll<RawRow>(
    cols.decoded(
      sql`SELECT ${cols.list}
           FROM attribute_option_links AS attributeOptionLink
           JOIN attribute_options AS attributeOption
             ON attributeOption.id = attributeOptionLink.option_id
           ${joinSql}
          WHERE attributeOptionLink.entity_type = ${kind}
            AND attributeOption.attribute_id = ${attributeId}
          ORDER BY attributeOptionLink.option_id,
                   attributeOptionLink.entity_id`,
    ),
  );
  return rows.map(mapRow);
};

const queryListingUse = (attributeId: number): Promise<AttributeUseRow[]> => {
  const listing = tableNode(tables.listings, "listing");
  const cols = pickedColumns({
    active: listing.active,
    id: listing.id,
    name: listing.name,
    option_id: OPTION_LINK.optionId,
  });
  return queryTargetUse<AttributeUseRow>(
    attributeId,
    "listing",
    cols,
    sql`JOIN listings AS listing ON listing.id = attributeOptionLink.entity_id`,
    (row) => row,
  );
};

const stockUseQuery = <Status extends string>(spec: {
  readonly codeColumn: "path" | "sku";
  readonly kind: "stock_item" | "stock_location";
  readonly machine: {
    readonly deletable: (row: { status: Status }) => boolean;
  };
  readonly table: "stock_items" | "stock_locations";
}): ((attributeId: number) => Promise<AttributeUseRow[]>) => {
  const alias = spec.kind === "stock_item" ? "stockItem" : "stockLocation";
  const node =
    spec.table === "stock_items"
      ? tableNode(tables.stock_items, alias)
      : tableNode(tables.stock_locations, alias);
  const cols = pickedColumns({
    code:
      spec.codeColumn === "sku"
        ? (node as ReturnType<typeof tableNode<"stock_items">>).sku
        : (node as ReturnType<typeof tableNode<"stock_locations">>).path,
    id: node.id,
    name: node.name,
    option_id: OPTION_LINK.optionId,
    status: node.status,
  });
  const joinSql =
    spec.table === "stock_items"
      ? sql`JOIN stock_items AS stockItem ON stockItem.id = attributeOptionLink.entity_id`
      : sql`JOIN stock_locations AS stockLocation ON stockLocation.id = attributeOptionLink.entity_id`;
  return (attributeId) =>
    queryTargetUse<{
      code: string;
      id: number;
      name: string;
      option_id: number;
      status: Status;
    }>(attributeId, spec.kind, cols, joinSql, (row) => ({
      active: !spec.machine.deletable(row),
      id: row.id,
      name: `${row.code} — ${row.name}`,
      option_id: row.option_id,
    }));
};

const QUERY_ATTRIBUTE_USE: Record<
  AttributeTargetKind,
  (attributeId: number) => Promise<AttributeUseRow[]>
> = {
  listing: queryListingUse,
  stock_item: stockUseQuery<StockItemStatus>({
    codeColumn: "sku",
    kind: "stock_item",
    machine: STOCK_ITEM_MACHINE,
    table: "stock_items",
  }),
  stock_location: stockUseQuery<StockLocationStatus>({
    codeColumn: "path",
    kind: "stock_location",
    machine: STOCK_LOCATION_MACHINE,
    table: "stock_locations",
  }),
};

/** Which records of each given kind selected an attribute's options. */
export const getAttributeUse = async (
  attributeId: number,
  kinds: readonly AttributeTargetKind[],
): Promise<AttributeKindUse[]> =>
  await mapParallel(async (kind: AttributeTargetKind) => {
    const rows = await QUERY_ATTRIBUTE_USE[kind](attributeId);
    const records = sort(
      (a: AttributeUseRow, b: AttributeUseRow) => a.id - b.id,
    )(uniqueBy((row: AttributeUseRow) => row.id)(rows)).map(
      ({ active, id, name }) => ({ active, id, name }),
    );
    return {
      idsByOption: groupToMap(
        (row: AttributeUseRow) => row.option_id,
        (row) => row.id,
      )(rows),
      kind,
      records,
    };
  })(kinds);
