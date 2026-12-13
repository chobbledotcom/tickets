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
import type {
  ResolvedWarehouseScan,
  StockLabelPage,
} from "#shared/stock/labels-and-scans.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
  StockItemStatusSchema,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  PositiveWholeNumber,
  StockLabelPresetIdSchema,
  StockLocationKindSchema,
  StockScanTokenSchema,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
import {
  IdempotencyKeySchema,
  SkippedAccessoryReasonSchema,
  type StockLocationOverload,
} from "#shared/stock/scanner.ts";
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

const STOCK_ITEM_NAME_SKU = {
  ...stringFields("name", "sku"),
  status: StockItemStatusSchema,
};

/** Wire shape of one required accessory blocking a kit from being ready. */
export const KitBlockerSchema = v.object({
  ...STOCK_ITEM_NAME_SKU,
  available_quantity: NonNegativeWholeNumber,
  item_id: PositiveWholeNumber,
  reason: KitBlockerReasonSchema,
  required_quantity: PositiveWholeNumber,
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

const stockTargetVariant = <
  ItemEntries extends v.ObjectEntries,
  LocationEntries extends v.ObjectEntries,
>(
  itemEntries: ItemEntries,
  locationEntries: LocationEntries,
) =>
  v.variant("kind", [
    v.object({ kind: v.literal("stock_item"), ...itemEntries }),
    v.object({ kind: v.literal("stock_location"), ...locationEntries }),
  ]);

const stockKindVariant = <
  ItemFields extends v.ObjectEntries,
  LocationFields extends v.ObjectEntries,
>(
  itemFields: ItemFields,
  locationFields: LocationFields,
) =>
  stockTargetVariant(
    { ...STOCK_SCAN_WIRE_FIELDS, ...itemFields },
    { ...STOCK_SCAN_WIRE_FIELDS, ...locationFields },
  );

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

/** Request body for `POST /api/admin/stock-items/:itemId/transition`. */
export const StockItemTransitionBodySchema = v.object({
  ...STOCK_ITEM_MACHINE.TransitionSchema.entries,
  idempotency_key: v.optional(IdempotencyKeySchema),
});

/** Request body for `POST /api/admin/stock-items/:itemId/move`. */
export const StockItemMoveBodySchema = v.object({
  allow_overload: v.optional(v.boolean("allow_overload must be true or false")),
  idempotency_key: v.optional(IdempotencyKeySchema),
  include_accessories: v.optional(
    v.boolean("include_accessories must be true or false"),
  ),
  location_id: integerAtLeast(1, "location_id must be a positive whole number"),
  [REVISION_FIELD]: RevisionSchema,
});

/** One overloaded location reported by a `409 location_overloaded` move refusal. */
export const StockLocationOverloadSchema = v.object({
  location_id: PositiveWholeNumber,
  location_path: v.string(),
  max_volume_cm3: v.nullable(NonNegativeWholeNumber),
  max_weight_g: v.nullable(NonNegativeWholeNumber),
  projected_volume_cm3: NonNegativeWholeNumber,
  projected_weight_g: NonNegativeWholeNumber,
});

/** Wire shape of a `409 location_overloaded` move conflict. */
export const StockLocationOverloadConflictSchema = v.object({
  code: v.literal("location_overloaded"),
  error: NonEmptyTextSchema,
  overload: StockLocationOverloadSchema,
});

const stockItemRefSchema = <Extra extends v.ObjectEntries>(extra: Extra) =>
  v.object({
    ...stringFields("name", "sku"),
    id: PositiveWholeNumber,
    ...extra,
  });

export const MovedAccessoryWireSchema = stockItemRefSchema({
  revision: RevisionSchema,
});

export const SkippedAccessoryWireSchema = stockItemRefSchema({
  reason: SkippedAccessoryReasonSchema,
});

export const AuditItemWireSchema = stockItemRefSchema({
  location_id: PositiveWholeNumber,
  location_path: v.string(),
  quantity: NonNegativeWholeNumber,
  revision: RevisionSchema,
  status: StockItemStatusSchema,
});

export const InspectAccessoryWireSchema = v.object({
  ...STOCK_ITEM_NAME_SKU,
  accessory_item_id: PositiveWholeNumber,
  location_path: v.string(),
  packed_inside_parent: v.boolean(),
  quantity_required: PositiveWholeNumber,
  required_in_kit: v.boolean(),
});

export const InspectAttributeWireSchema = v.object({
  attribute_name: v.string(),
  option_text: v.string(),
});

const LOCATION_REF_FIELDS = {
  ...stringFields("name", "path"),
  id: PositiveWholeNumber,
  status: StockLocationStatusSchema,
};

export const InspectLocationRefWireSchema = v.object(LOCATION_REF_FIELDS);

/** Move response envelope around `itemSchema`. */
export const moveResponseSchema = <ItemSchema extends v.GenericSchema>(
  itemSchema: ItemSchema,
) =>
  v.object({
    item: itemSchema,
    location_capacity: LocationCapacitySchema,
    moved_accessories: v.array(MovedAccessoryWireSchema),
    replayed: v.boolean(),
    skipped_accessories: v.array(SkippedAccessoryWireSchema),
  });

const inspectItemEntries = <ItemSchema extends v.GenericSchema>(
  item: ItemSchema,
) => ({
  accessories: v.array(InspectAccessoryWireSchema),
  allowed_events: v.array(STOCK_ITEM_MACHINE.EventSchema),
  attributes: v.array(InspectAttributeWireSchema),
  item,
  kit_summary: KitSummarySchema,
  location: InspectLocationRefWireSchema,
});

const inspectLocationEntries = <LocationSchema extends v.GenericSchema>(
  location: LocationSchema,
) => ({
  allowed_events: v.array(STOCK_LOCATION_MACHINE.EventSchema),
  capacity: LocationCapacitySchema,
  expected_items: v.array(AuditItemWireSchema),
  location,
});

/** Inspect response envelope around `itemSchema` and `locationSchema`. */
export const inspectResponseSchema = <
  ItemSchema extends v.GenericSchema,
  LocationSchema extends v.GenericSchema,
>(
  itemSchema: ItemSchema,
  locationSchema: LocationSchema,
) =>
  stockTargetVariant(
    inspectItemEntries(itemSchema),
    inspectLocationEntries(locationSchema),
  );

/** Browser-pure item/location wire projections for `/stock-scanner.js`. */
const ScannerItemWireSchema = v.looseObject({
  id: PositiveWholeNumber,
  name: v.string(),
  quantity: NonNegativeWholeNumber,
  revision: RevisionSchema,
  sku: v.string(),
  status: StockItemStatusSchema,
  weight_g: v.nullable(NonNegativeWholeNumber),
});

const ScannerLocationWireSchema = v.looseObject(LOCATION_REF_FIELDS);

export const ScannerMoveResponseSchema = moveResponseSchema(
  ScannerItemWireSchema,
);
export const ScannerTransitionResponseSchema = v.object({
  item: ScannerItemWireSchema,
  replayed: v.optional(v.boolean()),
});
export const ScannerInspectItemSchema = v.object({
  kind: v.literal("stock_item"),
  ...inspectItemEntries(ScannerItemWireSchema),
});
export const ScannerInspectLocationSchema = v.object({
  kind: v.literal("stock_location"),
  ...inspectLocationEntries(ScannerLocationWireSchema),
});
export const ScannerInspectResponseSchema = v.variant("kind", [
  ScannerInspectItemSchema,
  ScannerInspectLocationSchema,
]);

/** Recursively rename every object key in a plain wire value to snake_case. */
const toWireValue = (value: unknown): unknown =>
  typeof value !== "object" || value === null
    ? value
    : Array.isArray(value)
      ? value.map(toWireValue)
      : mapValues(snakeCaseKeys(value), toWireValue);

export const serializeWire =
  <Input, Schema extends v.GenericSchema>(schema: Schema) =>
  (value: Input): v.InferOutput<Schema> =>
    v.parse(schema, toWireValue(value));

export const wireMoveOverloadConflict = serializeWire<
  {
    readonly code: "location_overloaded";
    readonly error: string;
    readonly overload: StockLocationOverload;
  },
  typeof StockLocationOverloadConflictSchema
>(StockLocationOverloadConflictSchema);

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
