// effects: pure
/** Wire schemas and HTML form readers for stock allocations. */

import * as v from "valibot";
import { isNotNullish } from "#fp";
import { type CamelCasedDeep, camelCaseKeys } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  ALLOCATION_BLOCKER_REASONS,
  type AllocationCoreFields,
  SIMPLE_ALLOCATION_CHECK_CODES,
  SIMPLE_ALLOCATION_CREATE_CODES,
} from "#shared/stock/allocations.ts";
import {
  ALLOCATION_CREATE_STATUSES,
  type AllocationCreateStatus,
  AllocationCreateStatusSchema,
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
  StockAllocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  IdempotencyKeySchema,
  NonNegativeWholeNumber,
  PositiveWholeNumber,
  parseFormWithSchema,
  readOptionalQuantityField,
  StockQuantitySchema,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
import { stockItemRefSchema } from "#shared/stock/wire.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";
import { parsePositiveInt, parseSignedInt } from "#shared/validation/number.ts";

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
export const StockAllocationBlockerSchema = stockItemRefSchema({
  available: v.optional(NonNegativeWholeNumber),
  conflict_day: v.optional(v.nullable(IsoDateSchema)),
  item_id: PositiveWholeNumber,
  reason: v.picklist(ALLOCATION_BLOCKER_REASONS),
  requested: PositiveWholeNumber,
});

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
    available: NonNegativeWholeNumber,
    code: v.literal("insufficient_quantity"),
    conflict_day: v.optional(IsoDateSchema),
    error: v.string(),
    requested: PositiveWholeNumber,
  }),
  v.object({
    code: v.picklist([
      ...SIMPLE_ALLOCATION_CHECK_CODES,
      ...SIMPLE_ALLOCATION_CREATE_CODES,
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
export type StockAllocationWarning = CamelCasedDeep<
  v.InferOutput<typeof StockAllocationWarningSchema>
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

const ALLOCATE_FORM_ERRORS = {
  listing_attendee_id: "booking_missing",
  status: "status_invalid",
  stock_item_id: "item_missing",
} as const;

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
  const parsed = parseFormWithSchema(
    CreateStockAllocationBodySchema,
    {
      include_kit:
        includeKit === "true" || includeKit === "1" ? true : undefined,
      listing_attendee_id: parseSignedInt(form.getString("listingAttendeeId")),
      quantity: readOptionalQuantityField(form, "quantity"),
      status: form.getString("status") || undefined,
      stock_item_id: parseSignedInt(form.getString("stockItemId")),
    },
    ALLOCATE_FORM_ERRORS,
    "quantity_invalid",
  );
  return parsed.ok ? okResult(allocationCreateFromWire(parsed.value)) : parsed;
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
