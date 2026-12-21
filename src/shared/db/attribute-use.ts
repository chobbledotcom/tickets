/** Read which records (listings, stock items, or stock locations) selected
 *  options of one attribute, for the attribute detail and option edit pages. */

import type { AttributeTargetKind } from "#db/attributes/target.ts";
import { type PagePart, projectPageRows, readPage } from "#db/fill-together.ts";
import type { ListingOption } from "#db/listings/catalog.ts";
import { type Expr, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import {
  type TableHandle,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import { groupToMap, sort, uniqueBy } from "#fp";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";
import {
  type STOCK_TARGET_TABLES,
  STOCK_TARGETS,
  type StockTargetKind,
  stockOptionLabel,
} from "#shared/stock/targets.ts";

type AttributeUseRow = {
  readonly active: boolean;
  readonly id: number;
  readonly name: string;
  readonly optionId: number;
};

export type AttributeKindUse = {
  readonly idsByOption: Map<number, number[]>;
  readonly kind: AttributeTargetKind;
  readonly records: ListingOption[];
};

const attributeUseQuery = <Name extends TableWithId>(
  attributeId: number,
  kind: AttributeTargetKind,
  table: TableHandle<Name>,
) =>
  from(tables.attribute_option_links, { option: {} })
    .join("target", table, (row) =>
      equal((row.target as { id: Expr<number> }).id, row.entityId),
    )
    .where((row) => [
      equal(row.entityType, kind),
      equal(row.option.attributeId, attributeId),
    ])
    .orderBy((row) => [row.optionId, row.entityId]);

const usageByOption = (
  kind: AttributeTargetKind,
  rows: AttributeUseRow[],
): AttributeKindUse => {
  const records = sort((a: AttributeUseRow, b: AttributeUseRow) => a.id - b.id)(
    uniqueBy((row: AttributeUseRow) => row.id)(rows),
  ).map(({ active, id, name }) => ({ active, id, name }));
  return {
    idsByOption: groupToMap(
      (row: AttributeUseRow) => row.optionId,
      (row) => row.id,
    )(rows),
    kind,
    records,
  };
};

const queryListingUse = (attributeId: number) =>
  projectPageRows(
    attributeUseQuery(attributeId, "listing", tables.listings).select(
      (row) => ({
        active: row.target.active,
        id: row.target.id,
        name: row.target.name,
        optionId: row.optionId,
      }),
    ),
    (rows) => usageByOption("listing", rows),
  );

type StockTableName = (typeof STOCK_TARGET_TABLES)[StockTargetKind];

const stockUseQuery =
  <Kind extends StockTargetKind, Status extends string>(spec: {
    readonly code: (
      target: Node<(typeof STOCK_TARGETS)[Kind]["table"]>,
    ) => Expr<string>;
    readonly deletable: (row: { readonly status: Status }) => boolean;
    readonly kind: Kind;
  }) =>
  (attributeId: number) => {
    const table = tables[STOCK_TARGETS[spec.kind].table] as TableHandle<
      (typeof STOCK_TARGETS)[Kind]["table"]
    >;
    const targetOf = (target: Node<(typeof STOCK_TARGETS)[Kind]["table"]>) =>
      target as Node<StockTableName>;
    const query = attributeUseQuery(attributeId, spec.kind, table).select(
      (row) => ({
        code: spec.code(row.target),
        id: targetOf(row.target).id,
        name: targetOf(row.target).name,
        optionId: row.optionId,
        status: targetOf(row.target).status,
      }),
    );
    return projectPageRows(query, (rows) => {
      const uses = rows.map((row) => ({
        active: !spec.deletable({ status: row.status as Status }),
        id: row.id,
        name: stockOptionLabel(row),
        optionId: row.optionId,
      }));
      return usageByOption(spec.kind, uses);
    });
  };

const QUERY_ATTRIBUTE_USE: Record<
  AttributeTargetKind,
  (attributeId: number) => PagePart<AttributeKindUse>
> = {
  listing: queryListingUse,
  stock_item: stockUseQuery({
    code: (item) => item.sku,
    deletable: STOCK_ITEM_MACHINE.deletable,
    kind: "stock_item",
  }),
  stock_location: stockUseQuery({
    code: (location) => location.path,
    deletable: STOCK_LOCATION_MACHINE.deletable,
    kind: "stock_location",
  }),
};

/** Which records of each given kind selected an attribute's options. */
export const getAttributeUse = async (
  attributeId: number,
  kinds: readonly AttributeTargetKind[],
): Promise<AttributeKindUse[]> => {
  const parts = Object.fromEntries(
    kinds.map(
      (kind) => [kind, QUERY_ATTRIBUTE_USE[kind](attributeId)] as const,
    ),
  );
  return Object.values(await readPage(parts));
};
