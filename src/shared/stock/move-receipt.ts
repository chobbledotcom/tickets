// effects: pure
/** Schema-checked move receipts stored on keyed stock movements and the shared
 *  move response factory used by both the Admin JSON API and the scanner UI. */

import * as v from "valibot";
import { type CamelCasedDeep, camelCaseKeys } from "#shared/column-names.ts";
import { parseJsonResult } from "#shared/read-json.ts";
import {
  PositiveWholeNumber,
  SkippedAccessoryReasonSchema,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import {
  LocationCapacitySchema,
  ScannerItemWireSchema,
  serializeWire,
  stockItemIdRefSchema,
} from "#shared/stock/wire.ts";
import { kindObject } from "#shared/validation/kind.ts";

/* jscpd:ignore-start -- static wire schema declarations */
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
export type PartialMove = v.InferOutput<typeof PartialMoveWireSchema>;

/** Required receipt payload fields captured at move commit time. */
const MOVE_RECEIPT_FIELDS = {
  destination_id: PositiveWholeNumber,
  destination_path: v.string(),
  moved_accessories: v.array(MovedAccessoryWireSchema),
  partial_moves: v.array(PartialMoveWireSchema),
  skipped_accessories: v.array(SkippedAccessoryWireSchema),
  sku: v.string(),
};

/** Public recorded receipt attached to fresh moves and replays with stored evidence. */
export const RecordedMoveReceiptSchema = v.strictObject({
  ...MOVE_RECEIPT_FIELDS,
  kind: v.literal("recorded"),
  version: v.literal(1),
});
export type RecordedMoveReceipt = CamelCasedDeep<
  v.InferOutput<typeof RecordedMoveReceiptSchema>
>;

/** Marker for an older keyed movement created before receipts existed. */
export const LegacyUnknownReceiptSchema = kindObject("legacy_unknown");

/** Public receipt evidence on a stock move response. */
export const ReceiptEvidenceSchema = v.variant("kind", [
  RecordedMoveReceiptSchema,
  LegacyUnknownReceiptSchema,
]);
export type MoveReceiptEvidence = CamelCasedDeep<
  v.InferOutput<typeof ReceiptEvidenceSchema>
>;

/** Stored receipt payload inside `stock_movements.receipt_json` (adds command
 *  options checked on replay and stripped before public serialization). */
export const StoredMoveReceiptSchema = v.strictObject({
  ...MOVE_RECEIPT_FIELDS,
  allow_overload: v.boolean(),
  include_accessories: v.boolean(),
  kind: v.literal("recorded"),
  version: v.literal(1),
});
export type StoredMoveReceipt = CamelCasedDeep<
  v.InferOutput<typeof StoredMoveReceiptSchema>
>;
/* jscpd:ignore-end */

const serializeStoredReceipt = serializeWire(StoredMoveReceiptSchema);

/** Validate and serialize one move receipt for `stock_movements.receipt_json`. */
export const encodeStoredMoveReceipt = (receipt: StoredMoveReceipt): string =>
  JSON.stringify(serializeStoredReceipt(receipt));

/** Parse and validate one stored `stock_movements.receipt_json` value.
 *  Throws a fault when stored JSON is malformed or breaks its schema. */
export const parseStoredMoveReceipt = (raw: string): StoredMoveReceipt => {
  const parsed = parseJsonResult(raw);
  if (!parsed.ok) {
    throw new Error("Stored stock move receipt is not valid JSON");
  }
  return camelCaseKeys(v.parse(StoredMoveReceiptSchema, parsed.value));
};

/** Project a stored receipt to its public evidence without command options. */
export const publicMoveReceiptOf = ({
  allowOverload: _allowOverload,
  includeAccessories: _includeAccessories,
  ...recorded
}: StoredMoveReceipt): RecordedMoveReceipt => recorded;

/** Build a recorded receipt for a move with zero accessory or partial changes. */
export const emptyRecordedMoveReceipt = (
  sku: string,
  destination: { readonly id: number; readonly path: string },
): RecordedMoveReceipt => ({
  destinationId: destination.id,
  destinationPath: destination.path,
  kind: "recorded",
  movedAccessories: [],
  partialMoves: [],
  skippedAccessories: [],
  sku,
  version: 1,
});

/** Shared response factory for both `StockItemMoveResponseSchema` and
 *  `ScannerMoveResponseSchema`. Known moves carry derived accessory and partial
 *  lists. `legacy_unknown` replays never translate unknown into empty lists. */
export const itemMoveResponseSchema = <ItemSchema extends v.GenericSchema>(
  itemSchema: ItemSchema,
) => {
  const base = {
    current_location_path: v.string(),
    item: itemSchema,
    location_capacity: LocationCapacitySchema,
    replayed: v.boolean(),
  };
  return v.union([
    v.strictObject({
      ...base,
      moved_accessories: v.array(MovedAccessoryWireSchema),
      partial_moves: v.optional(v.array(PartialMoveWireSchema)),
      receipt: RecordedMoveReceiptSchema,
      skipped_accessories: v.array(SkippedAccessoryWireSchema),
    }),
    v.strictObject({
      ...base,
      receipt: LegacyUnknownReceiptSchema,
    }),
  ]);
};

/** Browser-pure move response schema consumed by `/stock-scanner.js`. */
export const ScannerMoveResponseSchema = itemMoveResponseSchema(
  ScannerItemWireSchema,
);

/** Derive the public move response payload from one receipt and live state. */
export const projectMoveResponse = <Item, Capacity>(input: {
  readonly currentLocationPath: string;
  readonly item: Item;
  readonly locationCapacity: Capacity;
  readonly receipt: MoveReceiptEvidence;
  readonly replayed: boolean;
}) => {
  const { currentLocationPath, item, locationCapacity, receipt, replayed } =
    input;
  if (receipt.kind === "legacy_unknown") {
    return { currentLocationPath, item, locationCapacity, receipt, replayed };
  }
  return {
    currentLocationPath,
    item,
    locationCapacity,
    movedAccessories: receipt.movedAccessories,
    ...(receipt.partialMoves.length > 0
      ? { partialMoves: receipt.partialMoves }
      : {}),
    receipt,
    replayed,
    skippedAccessories: receipt.skippedAccessories,
  };
};
