// effects: pure
import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";

const stockTarget = <
  const Segment extends string,
  const Fields extends string,
  const Singular extends string,
  const Table extends string,
  const Scope extends string,
  const ScanCode extends string,
>(
  segment: Segment,
  fields: Fields,
  singular: Singular,
  table: Table,
  attributeScope: Scope,
  scanCode: ScanCode,
) => ({
  apiPath: `stock-${segment}` as const,
  attributeScope,
  basePath: `/admin/stock/${segment}` as const,
  fields,
  idParam: `${fields}Id` as const,
  scanCode,
  singular,
  table,
});

export const STOCK_TARGETS = {
  stock_item: stockTarget(
    "items",
    "item",
    "stockItem",
    "stock_items",
    "stock",
    "i",
  ),
  stock_location: stockTarget(
    "locations",
    "location",
    "stockLocation",
    "stock_locations",
    "location",
    "l",
  ),
};

export type StockTargetKind = keyof typeof STOCK_TARGETS;

export const StockTargetKindSchema = v.picklist(
  Object.keys(STOCK_TARGETS) as StockTargetKind[],
);

export const STOCK_TARGET_TABLES = mapValues(
  STOCK_TARGETS,
  (target) => target.table,
) as { [Kind in StockTargetKind]: (typeof STOCK_TARGETS)[Kind]["table"] };

/** Display label of one stock item or location: its code (SKU or path) and name. */
export const stockOptionLabel = ({
  code,
  name,
}: {
  readonly code: string;
  readonly name: string;
}): string => `${code} — ${name}`;

/** Compact scan token form (`whi:<token>` or `whl:<token>`). */
export const stockCompactScanCode = (
  kind: StockTargetKind,
  token: string,
): string => `wh${STOCK_TARGETS[kind].scanCode}:${token}`;
