/** Read which records (listings, stock items, or stock locations) selected
 *  options of one attribute, for the attribute detail and option edit pages. */

import type { AttributeTargetKind } from "#db/attributes/target.ts";
import { queryAll } from "#db/client.ts";
import type { ListingOption } from "#db/listings/catalog.ts";
import { type Expr, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import {
  type TableHandle,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import { groupToMap, mapParallel, sort, uniqueBy } from "#fp";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";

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

const queryListingUse = (attributeId: number): Promise<AttributeUseRow[]> =>
  queryAll(
    attributeUseQuery(attributeId, "listing", tables.listings).select(
      (row) => ({
        active: row.target.active,
        id: row.target.id,
        name: row.target.name,
        optionId: row.optionId,
      }),
    ),
  );

const stockUseQuery =
  <Name extends "stock_items" | "stock_locations">(spec: {
    readonly code: (target: Node<Name>) => Expr<string>;
    readonly deletableStatuses: readonly string[];
    readonly kind: "stock_item" | "stock_location";
    readonly table: TableHandle<Name>;
  }) =>
  async (attributeId: number): Promise<AttributeUseRow[]> => {
    const targetOf = (target: Node<Name>) =>
      target as Node<"stock_items"> | Node<"stock_locations">;
    const rows = await queryAll(
      attributeUseQuery(attributeId, spec.kind, spec.table).select((row) => ({
        code: spec.code(row.target),
        id: targetOf(row.target).id,
        name: targetOf(row.target).name,
        optionId: row.optionId,
        status: targetOf(row.target).status,
      })),
    );
    return rows.map((row) => ({
      active: !spec.deletableStatuses.includes(row.status),
      id: row.id,
      name: `${row.code} — ${row.name}`,
      optionId: row.optionId,
    }));
  };

const QUERY_ATTRIBUTE_USE: Record<
  AttributeTargetKind,
  (attributeId: number) => Promise<AttributeUseRow[]>
> = {
  listing: queryListingUse,
  stock_item: stockUseQuery({
    code: (item) => item.sku,
    deletableStatuses: STOCK_ITEM_MACHINE.deletableStatuses,
    kind: "stock_item",
    table: tables.stock_items,
  }),
  stock_location: stockUseQuery({
    code: (location) => location.path,
    deletableStatuses: STOCK_LOCATION_MACHINE.deletableStatuses,
    kind: "stock_location",
    table: tables.stock_locations,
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
        (row: AttributeUseRow) => row.optionId,
        (row) => row.id,
      )(rows),
      kind,
      records,
    };
  })(kinds);
