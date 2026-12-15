// effects: pure
/** The fixed words and limits of warehouse stock. */

import * as v from "valibot";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { integerAtLeast, parseSignedInt } from "#shared/validation/number.ts";

/** A whole number of at least 1, used for ids and revisions. */
export const PositiveWholeNumber = integerAtLeast(1);

/** Upper bound on link and allocation quantities per edge. */
export const MAX_STOCK_LINK_QUANTITY = 10_000;

/** Upper bound on accumulated nested kit quantities so multi-level kits,
 *  booking multiplications, and weight rollups stay exact safe integers. */
export const MAX_KIT_TOTAL_QUANTITY = 1_000_000;

/** A bounded positive whole number for required and allocated stock counts. */
export const StockQuantitySchema = v.pipe(
  PositiveWholeNumber,
  v.maxValue(MAX_STOCK_LINK_QUANTITY),
);

/** The largest length of one side: 100 m. The volume of a box with three such
 *  sides is 10^15 mm³, which a JavaScript whole number holds exactly. */
export const MAX_DIMENSION_MM = 100_000;

/** The largest weight: 1,000 tonnes. */
export const MAX_WEIGHT_G = 1_000_000_000;

/** The kinds of place that hold stock, from the largest to the smallest. */
export const STOCK_LOCATION_KINDS = [
  "site",
  "zone",
  "vehicle",
  "aisle",
  "rack",
  "shelf",
  "bin",
] as const;

export const StockLocationKindSchema = v.picklist(STOCK_LOCATION_KINDS);
export type StockLocationKind = v.InferOutput<typeof StockLocationKindSchema>;

/** The rank of each kind. A location sits only inside a location of a lower
 *  rank, so a warehouse can leave levels out but cannot nest them backwards.
 *  The ranks also limit the depth of the tree to six. */
export const STOCK_LOCATION_RANK: Readonly<Record<StockLocationKind, number>> =
  {
    aisle: 2,
    bin: 5,
    rack: 3,
    shelf: 4,
    site: 0,
    vehicle: 1,
    zone: 1,
  };

/** The words the activity log uses for a location. */
export const STOCK_LOCATION_ACTIVITY_NAME = "Stock location";

/* jscpd:ignore-start -- static data, not code */
/** Whether the record names a main item or an accessory. */
export const StockItemKindSchema = v.picklist(["primary", "accessory"]);
export type StockItemKind = v.InferOutput<typeof StockItemKindSchema>;

/** How a row counts its stock: one physical unit, or a batch of the same
 *  thing with a quantity. */
export const UNIT_TRACKING_MODE = "unit";
export const UNIT_QUANTITY = 1;
export const TrackingModeSchema = v.picklist([UNIT_TRACKING_MODE, "bulk"]);
export type TrackingMode = v.InferOutput<typeof TrackingModeSchema>;

/* jscpd:ignore-end */

/** What one row of the history of a stock item records. A row records the
 *  arrival of the item, one change of its status, or one move. */
export const StockMovementKindSchema = v.picklist([
  "receive",
  "status_change",
  "move",
]);
export type StockMovementKind = v.InferOutput<typeof StockMovementKindSchema>;

/** Text of 8 to 64 URL-safe characters. `textMessage` and `shapeMessage`
 *  name the field in a refusal. */
const urlSafeToken = (textMessage?: string, shapeMessage?: string) =>
  v.pipe(v.string(textMessage), v.regex(/^[A-Za-z0-9_-]{8,64}$/, shapeMessage));

/** Strict base64url token shape for permanent 128-bit scan tokens. */
export const StockScanTokenSchema = urlSafeToken();

/** Client-supplied replay identity for idempotent stock move and transition writes. */
export const IdempotencyKeySchema = urlSafeToken(
  "idempotency_key must be text",
  "idempotency_key must be 8 to 64 URL-safe characters",
);

/* jscpd:ignore-start -- static data, not code */
/** Why one reachable kit accessory was not moved alongside its parent item. */
export const SkippedAccessoryReasonSchema = v.picklist([
  "already_there",
  "different_location",
  "location_closed",
  "not_movable",
]);
export type SkippedAccessoryReason = v.InferOutput<
  typeof SkippedAccessoryReasonSchema
>;

/** Printable QR label sheet preset identifiers. */
export const StockLabelPresetIdSchema = v.picklist([
  "thermal_50x25",
  "thermal_62x29",
  "a4_3x8",
]);
export type StockLabelPresetId = v.InferOutput<typeof StockLabelPresetIdSchema>;
/* jscpd:ignore-end */

/** The words the activity log uses for a stock item. */
export const STOCK_ITEM_ACTIVITY_NAME = "Stock item";

/** The words the activity log uses for a stock pool. */
export const STOCK_POOL_ACTIVITY_NAME = "Stock pool";

/** The words the activity log uses for a stock allocation. */
export const STOCK_ALLOCATION_ACTIVITY_NAME = "Stock allocation";

/** What a new stock item holds when its write names no value: a single
 *  main item. The column defaults, the form, and the write all read these. */
export const STOCK_ITEM_DEFAULTS = {
  itemKind: "primary",
  quantity: UNIT_QUANTITY,
  trackingMode: UNIT_TRACKING_MODE,
} as const satisfies {
  itemKind: StockItemKind;
  quantity: number;
  trackingMode: TrackingMode;
};

/** A code as the stock tables keep it: trimmed and in capitals. Two codes
 *  that differ only in case are the same code. A SKU and each part of a
 *  location path are such codes. */
export const stockKeyText = (text: string): string => text.trim().toUpperCase();

/** Whether a link quantity violates a single-unit item's tracking mode. */
export const quantityExceedsUnit = (
  trackingMode: TrackingMode,
  quantityRequired: number,
): boolean =>
  trackingMode === UNIT_TRACKING_MODE && quantityRequired !== UNIT_QUANTITY;

/** Read the quantity box of an Attach link form, defaulting an empty box to 1. */
export const readOptionalQuantityField = (form: FormParams): number | null => {
  const raw = form.getString("quantityRequired").trim();
  return raw === "" ? UNIT_QUANTITY : parseSignedInt(raw);
};

/** First field path key reported by a failed Valibot parse, if any. */
export const firstIssueKey = (
  issues: readonly v.BaseIssue<unknown>[],
): unknown => issues[0]?.path?.[0]?.key;

/** Validate an Attach link form against its API body schema so HTML and JSON
 *  doors apply the same whole-number and default rules. */
export const parseAttachLinkBody = <
  Schema extends v.GenericSchema,
  MissingError extends string,
>(
  schema: Schema,
  raw: Record<string, unknown>,
  missingError: MissingError,
): Result<v.InferOutput<Schema>, MissingError | "quantity_invalid"> => {
  const parsed = v.safeParse(schema, raw);
  if (!parsed.success) {
    return errorResult(
      firstIssueKey(parsed.issues) === "quantity_required"
        ? "quantity_invalid"
        : missingError,
    );
  }
  return okResult(parsed.output);
};
