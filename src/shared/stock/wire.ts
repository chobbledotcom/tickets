// effects: pure
/** Wire schemas and typed snake_case serializers for stock calculators,
 *  location capacity meters, kit rollups, and warehouse settings. */

import { mapValues } from "@std/collections/map-values";
import * as v from "valibot";
import {
  type CamelCasedDeep,
  snakeCaseKeys,
  type WireInput,
} from "#shared/column-names.ts";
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
  IdempotencyKeySchema,
  PositiveWholeNumber,
  SkippedAccessoryReasonSchema,
  StockLabelPresetIdSchema,
  StockLocationKindSchema,
  StockScanTokenSchema,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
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

/** A wire shape that names one stock item: its name, its SKU, and `extra`. */
export const stockItemRefSchema = <Extra extends v.ObjectEntries>(
  extra: Extra,
) => v.object({ ...stringFields("name", "sku"), ...extra });

/** A wire shape that names one stock item by its id as well. */
export const stockItemIdRefSchema = <Extra extends v.ObjectEntries>(
  extra: Extra,
) => stockItemRefSchema({ id: PositiveWholeNumber, ...extra });

/** Wire shape of one required accessory blocking a kit from being ready. */
export const KitBlockerSchema = stockItemRefSchema({
  available_quantity: NonNegativeWholeNumber,
  item_id: PositiveWholeNumber,
  reason: KitBlockerReasonSchema,
  required_quantity: PositiveWholeNumber,
  status: StockItemStatusSchema,
});

/** Count each required accessory on hold once, even during repair.
 *  The count also includes accessories with a stored Reserved status. */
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

/** The status command that the transition body gives. */
export const StockItemTransitionCommandSchema = v.pipe(
  StockItemTransitionBodySchema,
  v.transform(({ idempotency_key, ...command }) => ({
    ...command,
    idempotencyKey: idempotency_key,
  })),
);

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

/** The move command that the move body gives. A flag that the body leaves
 *  out is off. */
export const StockItemMoveCommandSchema = v.pipe(
  StockItemMoveBodySchema,
  v.transform((body) => ({
    allowOverload: body.allow_overload ?? false,
    idempotencyKey: body.idempotency_key,
    includeAccessories: body.include_accessories ?? false,
    locationId: body.location_id,
    revision: body.revision,
  })),
);
export type MoveStockItemCommand = v.InferOutput<
  typeof StockItemMoveCommandSchema
>;

/** One overloaded location reported by a `409 location_overloaded` move refusal. */
export const StockLocationOverloadSchema = v.object({
  location_id: PositiveWholeNumber,
  location_path: v.string(),
  max_volume_cm3: v.nullable(NonNegativeWholeNumber),
  max_weight_g: v.nullable(NonNegativeWholeNumber),
  projected_volume_cm3: NonNegativeWholeNumber,
  projected_weight_g: NonNegativeWholeNumber,
});
/** One location whose weight or volume limit a move pushes further over. */
export type StockLocationOverload = CamelCasedDeep<
  v.InferOutput<typeof StockLocationOverloadSchema>
>;

/** Wire shape of a `409 location_overloaded` move conflict. */
export const StockLocationOverloadConflictSchema = v.object({
  code: v.literal("location_overloaded"),
  error: NonEmptyTextSchema,
  overload: StockLocationOverloadSchema,
});

/* jscpd:ignore-start -- static data, not code */
/** One accessory moved atomically alongside its parent item. */
export const MovedAccessoryWireSchema = stockItemIdRefSchema({
  revision: RevisionSchema,
});
export type MovedAccessory = CamelCasedDeep<
  v.InferOutput<typeof MovedAccessoryWireSchema>
>;

/** One reachable accessory that stayed behind during a parent move. */
export const SkippedAccessoryWireSchema = stockItemIdRefSchema({
  reason: SkippedAccessoryReasonSchema,
});
export type SkippedAccessory = CamelCasedDeep<
  v.InferOutput<typeof SkippedAccessoryWireSchema>
>;

/** One bulk item whose on-hand portion moved while checked-out units stayed out. */
export const PartialMoveWireSchema = v.object({
  count: PositiveWholeNumber,
  out: PositiveWholeNumber,
  sku: v.string(),
});
export type PartialMove = CamelCasedDeep<
  v.InferOutput<typeof PartialMoveWireSchema>
>;

/** One stock item snapshot compared in a warehouse bin audit. */
export const AuditItemWireSchema = stockItemIdRefSchema({
  location_id: PositiveWholeNumber,
  location_path: v.string(),
  quantity: NonNegativeWholeNumber,
  revision: RevisionSchema,
  status: StockItemStatusSchema,
});
export type AuditItemSummary = CamelCasedDeep<
  v.InferOutput<typeof AuditItemWireSchema>
>;

export const InspectAccessoryWireSchema = stockItemRefSchema({
  accessory_item_id: PositiveWholeNumber,
  location_path: v.string(),
  packed_inside_parent: v.boolean(),
  quantity_required: PositiveWholeNumber,
  required_in_kit: v.boolean(),
  status: StockItemStatusSchema,
});
export type InspectedAccessory = CamelCasedDeep<
  v.InferOutput<typeof InspectAccessoryWireSchema>
>;

export const InspectAttributeWireSchema = v.object({
  attribute_name: v.string(),
  option_text: v.string(),
});
export type InspectedAttribute = CamelCasedDeep<
  v.InferOutput<typeof InspectAttributeWireSchema>
>;
/* jscpd:ignore-end */

const LOCATION_REF_FIELDS = {
  ...stringFields("name", "path"),
  id: PositiveWholeNumber,
  status: StockLocationStatusSchema,
};

export const InspectLocationRefWireSchema = v.object(LOCATION_REF_FIELDS);

/** What a move response holds beside the item and the replay flag. */
export const MOVE_RESPONSE_FIELDS = {
  location_capacity: LocationCapacitySchema,
  moved_accessories: v.array(MovedAccessoryWireSchema),
  partial_moves: v.optional(v.array(PartialMoveWireSchema)),
  skipped_accessories: v.array(SkippedAccessoryWireSchema),
};

/** The response of one item write: the item as `itemSchema` gives it, whether
 *  the write was a replay, and `extra`. A transition has no extra field. */
export const itemWriteResponseSchema = <
  ItemSchema extends v.GenericSchema,
  Extra extends v.ObjectEntries,
>(
  itemSchema: ItemSchema,
  extra: Extra,
) => v.object({ item: itemSchema, replayed: v.boolean(), ...extra });

/** Inspect response envelope around `itemSchema` and `locationSchema`. */
export const inspectResponseSchema = <
  ItemSchema extends v.GenericSchema,
  LocationSchema extends v.GenericSchema,
>(
  itemSchema: ItemSchema,
  locationSchema: LocationSchema,
) =>
  stockTargetVariant(
    {
      accessories: v.array(InspectAccessoryWireSchema),
      allocated_quantity: NonNegativeWholeNumber,
      allowed_events: v.array(STOCK_ITEM_MACHINE.EventSchema),
      attributes: v.array(InspectAttributeWireSchema),
      checked_out_quantity: NonNegativeWholeNumber,
      held_quantity: NonNegativeWholeNumber,
      item: itemSchema,
      kit_summary: KitSummarySchema,
      location: InspectLocationRefWireSchema,
    },
    {
      allowed_events: v.array(STOCK_LOCATION_MACHINE.EventSchema),
      capacity: LocationCapacitySchema,
      expected_items: v.array(AuditItemWireSchema),
      location: locationSchema,
    },
  );

/** Browser-pure item/location wire projections for `/stock-scanner.js`. */
export const ScannerItemWireSchema = v.looseObject({
  id: PositiveWholeNumber,
  location_id: PositiveWholeNumber,
  name: v.string(),
  quantity: NonNegativeWholeNumber,
  revision: RevisionSchema,
  sku: v.string(),
  status: StockItemStatusSchema,
  tracking_mode: TrackingModeSchema,
  weight_g: v.nullable(NonNegativeWholeNumber),
});

export const ScannerMoveResponseSchema = itemWriteResponseSchema(
  ScannerItemWireSchema,
  MOVE_RESPONSE_FIELDS,
);
export const ScannerTransitionResponseSchema = itemWriteResponseSchema(
  ScannerItemWireSchema,
  {},
);
export const ScannerInspectResponseSchema = inspectResponseSchema(
  ScannerItemWireSchema,
  v.looseObject(LOCATION_REF_FIELDS),
);
export const [ScannerInspectItemSchema, ScannerInspectLocationSchema] =
  ScannerInspectResponseSchema.options;

/** Recursively rename every object key in a plain wire value to snake_case. */
const toWireValue = (value: unknown): unknown =>
  typeof value !== "object" || value === null
    ? value
    : Array.isArray(value)
      ? value.map(toWireValue)
      : mapValues(snakeCaseKeys(value), toWireValue);

/** A serializer of one wire shape. It takes the value under the names of
 *  the code or of the wire, and answers it under the names of the wire. */
export const serializeWire =
  <Schema extends v.GenericSchema, Input = WireInput<v.InferInput<Schema>>>(
    schema: Schema,
  ) =>
  (value: Input): v.InferOutput<Schema> =>
    v.parse(schema, toWireValue(value));

export const wireMoveOverloadConflict = serializeWire(
  StockLocationOverloadConflictSchema,
);

export const wireLocationCapacity = serializeWire<
  typeof LocationCapacitySchema,
  LocationCapacity
>(LocationCapacitySchema);

export const wireStockSummary = serializeWire<
  typeof StockItemSummarySchema,
  StockCollectionSummary
>(StockItemSummarySchema);

export const wireKitSummary = serializeWire<typeof KitSummarySchema, KitRollup>(
  KitSummarySchema,
);

export const wireWarehouseScanResult = serializeWire<
  typeof WarehouseScanResultSchema,
  ResolvedWarehouseScan
>(WarehouseScanResultSchema);

export const wireWarehouseScanConflict = serializeWire<
  typeof WarehouseScanConflictSchema,
  {
    readonly error: string;
    readonly matches: readonly ResolvedWarehouseScan[];
  }
>(WarehouseScanConflictSchema);

export const wireWarehouseLabels = serializeWire<
  typeof WarehouseLabelsResponseSchema,
  StockLabelPage
>(WarehouseLabelsResponseSchema);
