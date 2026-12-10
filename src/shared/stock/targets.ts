// effects: pure
import * as v from "valibot";

const stockTarget = <
  const Segment extends string,
  const Fields extends string,
  const Singular extends string,
  const Table extends string,
  const Scope extends string,
>(
  segment: Segment,
  fields: Fields,
  singular: Singular,
  table: Table,
  attributeScope: Scope,
) => ({
  apiPath: `stock-${segment}` as const,
  attributeScope,
  basePath: `/admin/stock/${segment}` as const,
  fields,
  idParam: `${fields}Id` as const,
  singular,
  table,
});

export const STOCK_TARGETS = {
  stock_item: stockTarget("items", "item", "stockItem", "stock_items", "stock"),
  stock_location: stockTarget(
    "locations",
    "location",
    "stockLocation",
    "stock_locations",
    "location",
  ),
};

export type StockTargetKind = keyof typeof STOCK_TARGETS;

export const StockTargetKindSchema = v.picklist(
  Object.keys(STOCK_TARGETS) as StockTargetKind[],
);

export const STOCK_TARGET_TABLES = Object.fromEntries(
  StockTargetKindSchema.options.map((kind) => [
    kind,
    STOCK_TARGETS[kind].table,
  ]),
) as { [Kind in StockTargetKind]: (typeof STOCK_TARGETS)[Kind]["table"] };
