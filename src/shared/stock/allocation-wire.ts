// effects: pure
/** Wire schemas and HTML form readers for stock allocations. */

import * as v from "valibot";
import { isNotNullish } from "#fp";
import type { CamelCasedDeep } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  ALLOCATION_BLOCKER_REASONS,
  type AllocationCoreFields,
  type BookingWindow,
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
import {
  IsoDateSchema,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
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

const ALLOCATION_TARGET_FIELDS = {
  listing_attendee_id: PositiveWholeNumber,
  stock_item_id: PositiveWholeNumber,
} as const;

/** Request body for creating one booking stock allocation (plus optional kit). */
export const CreateStockAllocationBodySchema = v.object({
  ...ALLOCATION_TARGET_FIELDS,
  idempotency_key: v.optional(IdempotencyKeySchema),
  include_kit: v.optional(v.boolean(), false),
  quantity: v.optional(StockQuantitySchema, UNIT_QUANTITY),
  status: v.optional(
    AllocationCreateStatusSchema,
    ALLOCATION_CREATE_STATUSES[0],
  ),
});

/** Non-null calendar-day range `[start_day, end_day)` where end follows start. */
export const DatedWindowSchema = v.pipe(
  v.strictObject({ end_day: IsoDateSchema, start_day: IsoDateSchema }),
  v.check(
    ({ end_day, start_day }) => start_day < end_day,
    "The end day must follow the start day.",
  ),
);

/** Reviewed calendar-day range `[start_day, end_day)`, or explicit null for undated. */
export const ReviewedDatesSchema = v.nullable(DatedWindowSchema);

/** Reviewed assignment fields shared by hold transfers and reviewed assignments. */
const REVIEWED_ASSIGNMENT_FIELDS = {
  ...ALLOCATION_TARGET_FIELDS,
  attendee_id: PositiveWholeNumber,
  expected_dates: ReviewedDatesSchema,
  expected_order_quantity: PositiveWholeNumber,
  idempotency_key: IdempotencyKeySchema,
  include_kit: v.boolean(),
  quantity: StockQuantitySchema,
} as const;

/** Request body for atomically transferring a manual hold to a named order. */
export const TransferHoldBodySchema = v.strictObject({
  ...REVIEWED_ASSIGNMENT_FIELDS,
  kind: v.literal("transfer_hold"),
  revision: RevisionSchema,
});

/** One required accessory that blocked a kit allocation. */
const StockAllocationBlockerSchema = stockItemRefSchema({
  available: v.optional(NonNegativeWholeNumber),
  conflict_day: v.optional(v.nullable(IsoDateSchema)),
  item_id: PositiveWholeNumber,
  reason: v.picklist(ALLOCATION_BLOCKER_REASONS),
  requested: PositiveWholeNumber,
});

/** 409 conflict body when a kit allocation hits blocked required accessories. */
const StockAllocationKitConflictSchema = v.object({
  blockers: v.array(StockAllocationBlockerSchema),
  code: v.literal("kit_blocked"),
  error: v.string(),
});

/** Conflict responses for `POST /api/admin/stock-allocations*`. */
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
    code: v.literal("order_changed"),
    current_dates: ReviewedDatesSchema,
    current_order_quantity: PositiveWholeNumber,
    error: v.string(),
    expected_dates: ReviewedDatesSchema,
    expected_order_quantity: PositiveWholeNumber,
  }),
  v.object({
    code: v.picklist([
      ...SIMPLE_ALLOCATION_CHECK_CODES,
      ...SIMPLE_ALLOCATION_CREATE_CODES,
      "stale",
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
> =>
  parseFormWithSchema(
    CreateStockAllocationBodySchema,
    {
      include_kit: form.getString("includeKit") === "1" ? true : undefined,
      listing_attendee_id: parseSignedInt(form.getString("listingAttendeeId")),
      quantity: readOptionalQuantityField(form, "quantity"),
      status: form.getString("status") || undefined,
      stock_item_id: parseSignedInt(form.getString("stockItemId")),
    },
    ALLOCATE_FORM_ERRORS,
    "quantity_invalid",
  );

/** Parsed command for transferring a manual hold to a reviewed order line. */
export type TransferHoldCommand = {
  readonly attendeeId: number;
  readonly expectedDates: BookingWindow;
  readonly expectedOrderQuantity: number;
  readonly idempotencyKey: string;
  readonly includeKit: boolean;
  readonly listingAttendeeId: number;
  readonly quantity: number;
  readonly revision: number;
  readonly stockItemId: number;
};

/** Project a `BookingWindow` to wire `{ start_day, end_day } | null`. */
export const wireBookingWindow = (
  window: BookingWindow,
): v.InferOutput<typeof ReviewedDatesSchema> =>
  window === null
    ? null
    : { end_day: window.endDay, start_day: window.startDay };

/** Convert a validated wire transfer command into domain `BookingWindow` types. */
export const transferHoldCommandFromWire = (
  body: v.InferOutput<typeof TransferHoldBodySchema>,
): TransferHoldCommand => ({
  attendeeId: body.attendee_id,
  expectedDates:
    body.expected_dates === null
      ? null
      : {
          endDay: parseDateStringOrThrow(
            body.expected_dates.end_day,
            "reviewed end date",
          ),
          startDay: parseDateStringOrThrow(
            body.expected_dates.start_day,
            "reviewed start date",
          ),
        },
  expectedOrderQuantity: body.expected_order_quantity,
  idempotencyKey: body.idempotency_key,
  includeKit: body.include_kit,
  listingAttendeeId: body.listing_attendee_id,
  quantity: body.quantity,
  revision: body.revision,
  stockItemId: body.stock_item_id,
});

/** Read and validate a manual hold transfer form. Absent date flags are refused
 *  rather than treated as consent to an undated order. */
export const readTransferHoldForm = (
  form: FormParams,
  stockItemId: number,
): Result<TransferHoldCommand, "invalid_request" | "quantity_invalid"> => {
  const datedFlag = form.getString("expectedDated");
  const expectedDates =
    datedFlag === "0"
      ? null
      : datedFlag === "1"
        ? {
            end_day: form.getString("expectedEndDay"),
            start_day: form.getString("expectedStartDay"),
          }
        : undefined;
  const parsed = v.safeParse(TransferHoldBodySchema, {
    attendee_id: parseSignedInt(form.getString("attendeeId")),
    expected_dates: expectedDates,
    expected_order_quantity: parseSignedInt(
      form.getString("expectedOrderQuantity"),
    ),
    idempotency_key: form.getString("idempotencyKey"),
    include_kit: form.getString("includeKit") === "1",
    kind: form.getString("kind"),
    listing_attendee_id: parseSignedInt(form.getString("listingAttendeeId")),
    quantity: parseSignedInt(form.getString("quantity")),
    revision: parseSignedInt(form.getString(REVISION_FIELD)),
    stock_item_id: stockItemId,
  });
  if (parsed.success)
    return okResult(transferHoldCommandFromWire(parsed.output));
  const firstKey = parsed.issues[0]?.path?.[0]?.key;
  return errorResult(
    firstKey === "quantity" ? "quantity_invalid" : "invalid_request",
  );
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
