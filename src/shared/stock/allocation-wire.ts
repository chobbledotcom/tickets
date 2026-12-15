// effects: pure
/** Wire schemas and HTML form readers for stock allocations. */

import * as v from "valibot";
import { isNotNullish } from "#fp";
import { camelCaseKeys } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { AllocationCoreFields } from "#shared/stock/allocations.ts";
import {
  ALLOCATION_CREATE_STATUSES,
  type AllocationCreateStatus,
  AllocationCreateStatusSchema,
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
  StockAllocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  firstIssueKey,
  IdempotencyKeySchema,
  PositiveWholeNumber,
  StockQuantitySchema,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";
import {
  integerAtLeast,
  parsePositiveInt,
  parseSignedInt,
} from "#shared/validation/number.ts";

/* jscpd:ignore-start -- static schema declarations */
/** Only these fields can leave the API. The replay key stays private. */
export const StockAllocationRowSchema = v.object({
  created: v.string(),
  id: PositiveWholeNumber,
  listing_attendee_id: PositiveWholeNumber,
  quantity: PositiveWholeNumber,
  revision: RevisionSchema,
  status: StockAllocationStatusSchema,
  stock_item_id: PositiveWholeNumber,
  updated_at: v.string(),
});

/** Request body for creating one booking stock allocation (plus optional kit). */
export const CreateStockAllocationBodySchema = v.object({
  idempotency_key: v.optional(IdempotencyKeySchema),
  include_kit: v.optional(v.boolean(), false),
  listing_attendee_id: PositiveWholeNumber,
  quantity: v.optional(StockQuantitySchema, UNIT_QUANTITY),
  status: v.optional(
    AllocationCreateStatusSchema,
    ALLOCATION_CREATE_STATUSES[0],
  ),
  stock_item_id: PositiveWholeNumber,
});

/** One required accessory that blocked a kit allocation. */
export const StockAllocationBlockerSchema = v.object({
  available: v.optional(integerAtLeast(0)),
  conflict_day: v.optional(v.nullable(IsoDateSchema)),
  item_id: PositiveWholeNumber,
  name: v.string(),
  reason: v.picklist([
    "date_conflict",
    "insufficient_quantity",
    "item_checked_out",
    "item_unavailable",
    "quantity_unit",
  ]),
  requested: PositiveWholeNumber,
  sku: v.string(),
});
/** @unread-fields external-output: JSON response body for kit conflicts. */
export type StockAllocationBlocker = v.InferOutput<
  typeof StockAllocationBlockerSchema
>;

/** 409 conflict body when a kit allocation hits blocked required accessories. */
export const StockAllocationKitConflictSchema = v.object({
  blockers: v.array(StockAllocationBlockerSchema),
  code: v.literal("kit_blocked"),
  error: v.string(),
});

/** Conflict responses for `POST /api/admin/stock-allocations`. */
export const StockAllocationConflictSchema = v.variant("code", [
  StockAllocationKitConflictSchema,
  v.object({
    code: v.literal("kit_quantity_overflow"),
    error: v.string(),
    item_id: PositiveWholeNumber,
  }),
  v.object({
    code: v.literal("date_conflict"),
    conflict_day: v.optional(IsoDateSchema),
    error: v.string(),
  }),
  v.object({
    available: integerAtLeast(0),
    code: v.literal("insufficient_quantity"),
    conflict_day: v.optional(IsoDateSchema),
    error: v.string(),
    requested: PositiveWholeNumber,
  }),
  v.object({
    code: v.picklist([
      "booking_missing",
      "booking_no_quantity",
      "idempotency_conflict",
      "item_checked_out",
      "item_missing",
      "item_unavailable",
      "quantity_unit",
    ]),
    error: v.string(),
  }),
]);

/** Non-blocking warning returned when a loss affects upcoming reservations. */
export const StockAllocationWarningSchema = v.object({
  affected_count: PositiveWholeNumber,
  kind: v.picklist(["bulk_future_shortage", "unit_future_reservations"]),
  sku: v.string(),
});
export type StockAllocationWarning = v.InferOutput<
  typeof StockAllocationWarningSchema
>;
/* jscpd:ignore-end */

/** Target pair of an allocation transition command. */
export type AllocationTransitionTarget = {
  readonly id: number;
  readonly revision: number;
};

/** Cap bulk form transition batches to stay well inside edge request limits. */
export const MAX_TRANSITION_TARGETS = 200;

export const allocationCreateFromWire = (
  body: v.InferOutput<typeof CreateStockAllocationBodySchema>,
) => camelCaseKeys(body);

/** A blank box uses the same default as an omitted JSON field. */
export const readAllocateStockForm = (
  form: FormParams,
): Result<
  AllocationCoreFields<AllocationCreateStatus> & {
    readonly includeKit: boolean;
  },
  "booking_missing" | "item_missing" | "quantity_invalid" | "status_invalid"
> => {
  const includeKit = form.getString("includeKit");
  const quantity = form.getString("quantity");
  const parsed = v.safeParse(CreateStockAllocationBodySchema, {
    include_kit: includeKit === "true" || includeKit === "1" ? true : undefined,
    listing_attendee_id: parseSignedInt(form.getString("listingAttendeeId")),
    quantity: quantity === "" ? undefined : parseSignedInt(quantity),
    status: form.getString("status") || undefined,
    stock_item_id: parseSignedInt(form.getString("stockItemId")),
  });
  if (!parsed.success) {
    const firstKey = firstIssueKey(parsed.issues);
    if (firstKey === "listing_attendee_id") {
      return errorResult("booking_missing");
    }
    if (firstKey === "stock_item_id") return errorResult("item_missing");
    if (firstKey === "status") return errorResult("status_invalid");
    return errorResult("quantity_invalid");
  }
  return okResult(allocationCreateFromWire(parsed.output));
};

const parseTargetPair = (raw: string): AllocationTransitionTarget | null => {
  const sep = raw.indexOf(":");
  if (sep === -1) return null;
  const id = parsePositiveInt(raw.slice(0, sep));
  const revision = parsePositiveInt(raw.slice(sep + 1));
  return id === null || revision === null ? null : { id, revision };
};

/** A bulk form gives one `id:revision` pair per target. */
export const readAllocationTransitionForm = (
  form: FormParams,
): Result<
  {
    readonly event: StockAllocationEvent;
    readonly targets: readonly AllocationTransitionTarget[];
  },
  "invalid_event" | "invalid_targets"
> => {
  const eventParsed = v.safeParse(
    STOCK_ALLOCATION_MACHINE.EventSchema,
    form.getString("event"),
  );
  if (!eventParsed.success) return errorResult("invalid_event");
  const rawTargets = form.getAll("target");
  const candidates =
    rawTargets.length > 0
      ? rawTargets
      : [`${form.getString("allocationId")}:${form.getString(REVISION_FIELD)}`];
  if (candidates.length > MAX_TRANSITION_TARGETS) {
    return errorResult("invalid_targets");
  }
  const targets = candidates.map(parseTargetPair);
  return targets.every(isNotNullish)
    ? okResult({ event: eventParsed.output, targets })
    : errorResult("invalid_targets");
};
