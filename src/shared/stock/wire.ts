// effects: pure
/** Wire schemas and typed snake_case serializers for stock calculators,
 *  location capacity meters, kit rollups, and warehouse settings. */

import { mapValues } from "@std/collections";
import * as v from "valibot";
import { snakeCaseKeys } from "#shared/column-names.ts";
import type {
  LocationCapacity,
  StockCollectionSummary,
} from "#shared/stock/calculators.ts";
import {
  KitBlockerReasonSchema,
  KitReadinessKindSchema,
  type KitRollup,
} from "#shared/stock/kit-rollup.ts";
import {
  type ResolvedWarehouseScan,
  type StockLabelPage,
  StockLabelPresetIdSchema,
  StockScanTokenSchema,
} from "#shared/stock/labels-and-scans.ts";
import {
  StockItemStatusSchema,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  PositiveWholeNumber,
  StockLocationKindSchema,
} from "#shared/stock/primitives.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { NonEmptyTextSchema, stringFields } from "#shared/validation/string.ts";

const NonNegativeWholeNumber = integerAtLeast(0);
const SignedWholeNumber = integerAtLeast(Number.MIN_SAFE_INTEGER);

/** Wire shape of one measured aggregate total. */
export const MeasuredTotalSchema = v.object({
  measured_items: NonNegativeWholeNumber,
  total: NonNegativeWholeNumber,
  unmeasured_items: NonNegativeWholeNumber,
});

/** The space of the units that sit inside a parent of the same set. The loose
 *  total beside it leaves that space out. */
const PACKED_INSIDE_FIELD = { packed_inside: NonNegativeWholeNumber };

/** Wire shape of one measured total of loose space (volume or footprint). */
const SpatialTotalSchema = v.object({
  ...MeasuredTotalSchema.entries,
  ...PACKED_INSIDE_FIELD,
});

/** Wire shape of one location capacity dimension (weight or volume). `used`
 *  is a lower bound when `unmeasured_items` is above zero. */
export const CapacityDimensionSchema = v.object({
  max: v.nullable(NonNegativeWholeNumber),
  measured_items: NonNegativeWholeNumber,
  overloaded: v.boolean(),
  percent: v.nullable(NonNegativeWholeNumber),
  remaining: v.nullable(SignedWholeNumber),
  unmeasured_items: NonNegativeWholeNumber,
  used: NonNegativeWholeNumber,
});

const COLLECTION_COUNT_FIELDS = {
  footprint_cm2: SpatialTotalSchema,
  item_count: NonNegativeWholeNumber,
  total_quantity: NonNegativeWholeNumber,
};

/** Wire shape of one warehouse location's live subtree capacity. */
export const LocationCapacitySchema = v.object({
  ...COLLECTION_COUNT_FIELDS,
  volume_cm3: v.object({
    ...CapacityDimensionSchema.entries,
    ...PACKED_INSIDE_FIELD,
  }),
  weight_g: CapacityDimensionSchema,
});

/** Wire shape of the physical summary over a filtered stock items list. */
export const StockItemSummarySchema = v.object({
  ...COLLECTION_COUNT_FIELDS,
  volume_cm3: SpatialTotalSchema,
  weight_g: MeasuredTotalSchema,
});

/** Wire shape of one required accessory blocking a kit from being ready. */
export const KitBlockerSchema = v.object({
  available_quantity: NonNegativeWholeNumber,
  item_id: PositiveWholeNumber,
  name: v.string(),
  reason: KitBlockerReasonSchema,
  required_quantity: PositiveWholeNumber,
  sku: v.string(),
  status: StockItemStatusSchema,
});

/** Wire shape of one item's kit readiness state. `reserved_count` counts the
 *  required accessories with the reserved status under either setting. */
export const KitReadinessSchema = v.object({
  blocking: v.array(KitBlockerSchema),
  kind: KitReadinessKindSchema,
  optional_count: NonNegativeWholeNumber,
  ready: NonNegativeWholeNumber,
  reserved_count: NonNegativeWholeNumber,
  total: NonNegativeWholeNumber,
});

/** Wire shape of one item's full kit rollup and readiness. */
export const KitSummarySchema = v.object({
  footprint_cm2: SpatialTotalSchema,
  readiness: KitReadinessSchema,
  volume_cm3: SpatialTotalSchema,
  weight_g: MeasuredTotalSchema,
});

/** Wire shape of the warehouse settings payload. */
export const WarehouseSettingsSchema = v.object({
  reserved_ready_for_kit: v.boolean(
    "reserved_ready_for_kit must be true or false",
  ),
});

/** Response envelope for `GET` and `PUT /api/admin/warehouse/settings`. */
export const WarehouseSettingsResponseSchema = v.object({
  warehouse_settings: WarehouseSettingsSchema,
});

const STOCK_SCAN_WIRE_FIELDS = {
  ...stringFields("code", "name", "scan_url"),
  id: PositiveWholeNumber,
  scan_token: StockScanTokenSchema,
};

const stockKindVariant = <
  ItemFields extends v.ObjectEntries,
  LocationFields extends v.ObjectEntries,
>(
  itemFields: ItemFields,
  locationFields: LocationFields,
) =>
  v.variant("kind", [
    v.object({
      ...STOCK_SCAN_WIRE_FIELDS,
      kind: v.literal("stock_item"),
      ...itemFields,
    }),
    v.object({
      ...STOCK_SCAN_WIRE_FIELDS,
      kind: v.literal("stock_location"),
      ...locationFields,
    }),
  ]);

/** Wire shape of one resolved scan lookup (`GET /api/admin/warehouse/scan`). */
export const WarehouseScanResultSchema = stockKindVariant(
  { path: v.string(), status: StockItemStatusSchema },
  { path: v.string(), status: StockLocationStatusSchema },
);

/** Wire shape of a 409 ambiguous scan lookup (`GET /api/admin/warehouse/scan`). */
export const WarehouseScanConflictSchema = v.object({
  error: NonEmptyTextSchema,
  matches: v.pipe(v.array(WarehouseScanResultSchema), v.minLength(2)),
});

/** Wire shape of one printable label preset (`GET /api/admin/warehouse/labels`). */
const StockLabelPresetWireSchema = v.object({
  columns: PositiveWholeNumber,
  height_mm: PositiveWholeNumber,
  id: StockLabelPresetIdSchema,
  rows: PositiveWholeNumber,
  width_mm: PositiveWholeNumber,
});

/** Wire shape of one rendered QR label (`GET /api/admin/warehouse/labels`). */
const StockLabelWireSchema = stockKindVariant(
  { subtitle: v.string(), svg: v.string() },
  { subtitle: StockLocationKindSchema, svg: v.string() },
);

/** Response envelope for `GET /api/admin/warehouse/labels`. */
export const WarehouseLabelsResponseSchema = v.object({
  labels: v.array(StockLabelWireSchema),
  page: PositiveWholeNumber,
  page_count: PositiveWholeNumber,
  preset: StockLabelPresetWireSchema,
  total: NonNegativeWholeNumber,
});

/** Recursively rename every object key in a plain wire value to snake_case. */
const toWireValue = (value: unknown): unknown =>
  typeof value !== "object" || value === null
    ? value
    : Array.isArray(value)
      ? value.map(toWireValue)
      : mapValues(snakeCaseKeys(value), toWireValue);

const serializeWire =
  <Input, Schema extends v.GenericSchema>(schema: Schema) =>
  (value: Input): v.InferOutput<Schema> =>
    v.parse(schema, toWireValue(value));

export const wireLocationCapacity = serializeWire<
  LocationCapacity,
  typeof LocationCapacitySchema
>(LocationCapacitySchema);

export const wireStockSummary = serializeWire<
  StockCollectionSummary,
  typeof StockItemSummarySchema
>(StockItemSummarySchema);

export const wireKitSummary = serializeWire<KitRollup, typeof KitSummarySchema>(
  KitSummarySchema,
);

export const wireWarehouseScanResult = serializeWire<
  ResolvedWarehouseScan,
  typeof WarehouseScanResultSchema
>(WarehouseScanResultSchema);

export const wireWarehouseScanConflict = serializeWire<
  {
    readonly error: string;
    readonly matches: readonly ResolvedWarehouseScan[];
  },
  typeof WarehouseScanConflictSchema
>(WarehouseScanConflictSchema);

export const wireWarehouseLabels = serializeWire<
  StockLabelPage,
  typeof WarehouseLabelsResponseSchema
>(WarehouseLabelsResponseSchema);
