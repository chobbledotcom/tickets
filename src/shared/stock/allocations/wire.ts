// effects: pure
/** Wire schemas and HTML form readers for stock allocations. */

import * as v from "valibot";
import { isNotNullish } from "#fp";
import type { CamelCasedDeep } from "#shared/column-names.ts";
import type { FormParams } from "#shared/form-data.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  ALLOCATION_BLOCKER_REASONS,
  type BookingWindow,
  type ExpectedReturnLocation,
  SIMPLE_ALLOCATION_CHECK_CODES,
  SIMPLE_ALLOCATION_CREATE_CODES,
} from "#shared/stock/allocations/rules.ts";
import {
  ALLOCATION_CREATE_STATUSES,
  type AllocationCreateStatus,
  AllocationCreateStatusSchema,
  DirectAllocationTransitionEventSchema,
  StockAllocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  IdempotencyKeySchema,
  NonNegativeWholeNumber,
  PositiveWholeNumber,
  StockLinkQuantitySchema,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
import {
  LocationCapacitySchema,
  stockItemRefSchema,
} from "#shared/stock/wire.ts";
import {
  IsoDateSchema,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { parsePositiveInt, parseSignedInt } from "#shared/validation/number.ts";
import {
  NonEmptyTextSchema,
  RequiredTextSchema,
} from "#shared/validation/string.ts";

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
  quantity: v.optional(StockLinkQuantitySchema, UNIT_QUANTITY),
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
  quantity: StockLinkQuantitySchema,
} as const;

/** Request body for assigning stock from a reviewed booking form. */
export const ReviewedAssignBodySchema = v.strictObject({
  ...REVIEWED_ASSIGNMENT_FIELDS,
  kind: v.literal("assign"),
  status: AllocationCreateStatusSchema,
});

/** Request body for atomically transferring a manual hold to a named order. */
export const TransferHoldBodySchema = v.strictObject({
  ...REVIEWED_ASSIGNMENT_FIELDS,
  hold_id: PositiveWholeNumber,
  hold_revision: RevisionSchema,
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
  error: NonEmptyTextSchema,
});

/** Conflict responses for `POST /api/admin/stock-allocations*`. */
export const StockAllocationConflictSchema = v.variant("code", [
  StockAllocationKitConflictSchema,
  v.object({
    code: v.literal("kit_quantity_overflow"),
    error: NonEmptyTextSchema,
    item_id: PositiveWholeNumber,
  }),
  v.object({
    code: v.literal("date_conflict"),
    conflict_day: v.optional(IsoDateSchema),
    error: NonEmptyTextSchema,
  }),
  v.object({
    available: NonNegativeWholeNumber,
    code: v.literal("insufficient_quantity"),
    conflict_day: v.optional(IsoDateSchema),
    error: NonEmptyTextSchema,
    requested: PositiveWholeNumber,
  }),
  v.object({
    code: v.literal("order_changed"),
    current_dates: ReviewedDatesSchema,
    current_order_quantity: PositiveWholeNumber,
    error: NonEmptyTextSchema,
    expected_dates: ReviewedDatesSchema,
    expected_order_quantity: PositiveWholeNumber,
  }),
  v.object({
    code: v.literal("return_destination_changed"),
    current_location_id: PositiveWholeNumber,
    current_location_path: NonEmptyTextSchema,
    error: NonEmptyTextSchema,
    expected_location_id: PositiveWholeNumber,
    sku: NonEmptyTextSchema,
  }),
  v.object({
    code: v.picklist([
      ...SIMPLE_ALLOCATION_CHECK_CODES,
      ...SIMPLE_ALLOCATION_CREATE_CODES,
      "loss_preview_changed",
      "refused",
      "stale",
    ]),
    error: NonEmptyTextSchema,
  }),
]);

/** Request body for `POST /api/admin/stock-allocations/:allocationId/transition`. */
const allocationTransitionFields = {
  event: v.picklist(["check_out", "cancel", "return", "mark_lost"]),
  expected_location_id: v.optional(PositiveWholeNumber),
  expected_location_path: v.optional(RequiredTextSchema),
  preview_token: v.optional(RequiredTextSchema),
  revision: RevisionSchema,
};

const allocationTransitionSchema = v.strictObject(allocationTransitionFields);

const validTransitionFields = (
  body: v.InferOutput<typeof allocationTransitionSchema>,
): boolean => {
  if (body.event === "mark_lost") {
    return (
      body.preview_token !== undefined &&
      body.expected_location_id === undefined &&
      body.expected_location_path === undefined
    );
  }
  if (body.preview_token !== undefined) return false;
  if (body.event === "return") {
    return (
      body.expected_location_path === undefined ||
      body.expected_location_id !== undefined
    );
  }
  return (
    body.expected_location_id === undefined &&
    body.expected_location_path === undefined
  );
};

export const AllocationTransitionBodySchema = v.pipe(
  allocationTransitionSchema,
  v.check(validTransitionFields, "Fields do not match the transition event."),
);

/** Non-blocking location overload returned on a committed stock return. */
export const ReturnLocationOverloadSchema = v.object({
  capacity: LocationCapacitySchema,
  location_id: PositiveWholeNumber,
  location_path: NonEmptyTextSchema,
});

/** Non-blocking warning returned when a loss affects upcoming reservations. */
export const StockAllocationWarningSchema = v.object({
  affected_count: PositiveWholeNumber,
  kind: v.picklist(["bulk_future_shortage", "unit_future_reservations"]),
  sku: NonEmptyTextSchema,
});
export type StockAllocationWarning = CamelCasedDeep<
  v.InferOutput<typeof StockAllocationWarningSchema>
>;
/* jscpd:ignore-end */

/** API clients can omit the destination or check the bin ID alone. */
export type AllocationTransitionTarget = (
  | ExpectedReturnLocation
  | {
      readonly expectedLocationId?: number | undefined;
      readonly expectedLocationPath?: never;
    }
) & {
  readonly id: number;
  readonly revision: number;
};

/** Cap bulk form transition batches to stay well inside edge request limits. */
export const MAX_TRANSITION_TARGETS = 200;

/** Reviewed booking dates and quantity compared inside the write transaction. */
export type ReviewedBookingFacts = {
  readonly expectedDates: BookingWindow;
  readonly expectedOrderQuantity: number;
};

type ReviewedAssignmentBase = ReviewedBookingFacts & {
  readonly attendeeId: number;
  readonly idempotencyKey: string;
  readonly includeKit: boolean;
  readonly listingAttendeeId: number;
  readonly quantity: number;
  readonly stockItemId: number;
};

/** Parsed command for assigning stock from a reviewed attendee Stock tab form. */
export type ReviewedAssignCommand = ReviewedAssignmentBase & {
  readonly kind: "assign";
  readonly status: AllocationCreateStatus;
};

/** Parsed command for transferring a manual hold to a reviewed order line. */
export type TransferHoldCommand = ReviewedAssignmentBase & {
  readonly holdId: number;
  readonly holdRevision: number;
  readonly kind: "transfer_hold";
  readonly revision: number;
};

/** Project a `BookingWindow` to wire `{ start_day, end_day } | null`. */
export const wireBookingWindow = (
  window: BookingWindow,
): v.InferOutput<typeof ReviewedDatesSchema> =>
  window === null
    ? null
    : { end_day: window.endDay, start_day: window.startDay };

const reviewedBaseFromWire = (
  body:
    | v.InferOutput<typeof ReviewedAssignBodySchema>
    | v.InferOutput<typeof TransferHoldBodySchema>,
): ReviewedAssignmentBase => ({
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
  stockItemId: body.stock_item_id,
});

/** Convert a validated wire transfer command into domain `BookingWindow` types. */
export const transferHoldCommandFromWire = (
  body: v.InferOutput<typeof TransferHoldBodySchema>,
): TransferHoldCommand => ({
  ...reviewedBaseFromWire(body),
  holdId: body.hold_id,
  holdRevision: body.hold_revision,
  kind: "transfer_hold",
  revision: body.revision,
});

const readReviewedFormBase = (form: FormParams, stockItemId: number | null) => {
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
  return {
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
    stock_item_id: stockItemId,
  };
};

const REVIEWED_ASSIGN_FIELD_ERRORS = {
  attendee_id: "booking_missing",
  listing_attendee_id: "booking_missing",
  quantity: "quantity_invalid",
  stock_item_id: "item_missing",
} as const;

type ReviewedAssignFormError =
  | (typeof REVIEWED_ASSIGN_FIELD_ERRORS)[keyof typeof REVIEWED_ASSIGN_FIELD_ERRORS]
  | "invalid_request";

const reviewedFormFieldError = <ErrorCode extends string>(
  issues: readonly [v.BaseIssue<unknown>, ...v.BaseIssue<unknown>[]],
  byField: Readonly<Record<string, ErrorCode>>,
): Result<never, ErrorCode | "invalid_request"> =>
  errorResult(byField[String(issues[0].path?.[0]?.key)] ?? "invalid_request");

/** Read and validate a reviewed order-assignment form from the Stock tab.
 *  Checks customer identity against the route attendee id and refuses absent
 *  date flags rather than treating them as consent to an undated order. */
export const readReviewedAssignForm = (
  form: FormParams,
  routeAttendeeId: number,
): Result<ReviewedAssignCommand, ReviewedAssignFormError> => {
  const parsed = v.safeParse(ReviewedAssignBodySchema, {
    ...readReviewedFormBase(
      form,
      parseSignedInt(form.getString("stockItemId")),
    ),
    status: form.getString("status"),
  });
  if (!parsed.success) {
    return reviewedFormFieldError(parsed.issues, REVIEWED_ASSIGN_FIELD_ERRORS);
  }
  if (parsed.output.attendee_id !== routeAttendeeId) {
    return errorResult("booking_missing");
  }
  return okResult({
    ...reviewedBaseFromWire(parsed.output),
    kind: "assign",
    status: parsed.output.status,
  });
};

/** Read and validate a manual hold transfer form. Absent date flags are refused
 *  rather than treated as consent to an undated order. */
export const readTransferHoldForm = (
  form: FormParams,
  stockItemId: number,
): Result<TransferHoldCommand, "invalid_request" | "quantity_invalid"> => {
  const parsed = v.safeParse(TransferHoldBodySchema, {
    ...readReviewedFormBase(form, stockItemId),
    hold_id: parsePositiveInt(form.getString("holdId")),
    hold_revision: parseSignedInt(form.getString("holdRevision")),
    revision: parseSignedInt(form.getString(REVISION_FIELD)),
  });
  return parsed.success
    ? okResult(transferHoldCommandFromWire(parsed.output))
    : reviewedFormFieldError(parsed.issues, { quantity: "quantity_invalid" });
};

const parseIdPair = (raw: string): readonly [number, number] | null => {
  const sep = raw.indexOf(":");
  if (sep === -1) return null;
  const first = parsePositiveInt(raw.slice(0, sep));
  const second = parsePositiveInt(raw.slice(sep + 1));
  return first === null || second === null ? null : [first, second];
};

const ReviewedReturnSchema = v.strictTuple([
  PositiveWholeNumber,
  PositiveWholeNumber,
  RequiredTextSchema,
]);

const singleDestination = (form: FormParams) => {
  const ids = form.getAll("expectedLocationId");
  const paths = form.getAll("expectedLocationPath");
  if (ids.length !== 1 || paths.length !== 1) return null;
  return [
    parsePositiveInt(form.getString("allocationId")),
    parsePositiveInt(form.getString("expectedLocationId")),
    paths[0],
  ];
};

/** Each Return target must match its own reviewed bin, in form order. */
export const readAllocationTransitionForm = (
  form: FormParams,
): Result<
  {
    readonly event: v.InferOutput<typeof DirectAllocationTransitionEventSchema>;
    readonly targets: readonly AllocationTransitionTarget[];
  },
  "invalid_event" | "invalid_targets"
> => {
  const eventParsed = v.safeParse(
    DirectAllocationTransitionEventSchema,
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
  const pairs = candidates.map(parseIdPair);
  if (!pairs.every(isNotNullish)) return errorResult("invalid_targets");
  const event = eventParsed.output;
  if (event !== "return") {
    return okResult({
      event,
      targets: pairs.map(([id, revision]) => ({ id, revision })),
    });
  }
  const destinations =
    rawTargets.length === 0
      ? [singleDestination(form)]
      : form.getAll("targetLocation");
  if (destinations.length !== pairs.length)
    return errorResult("invalid_targets");
  const targets = pairs.map(([id, revision], index) => {
    const raw = destinations[index];
    const reviewed = v.safeParse(
      ReviewedReturnSchema,
      typeof raw === "string" ? parseJsonOrNull(raw) : raw,
    );
    if (!reviewed.success) return null;
    const [allocationId, expectedLocationId, expectedLocationPath] =
      reviewed.output;
    return allocationId === id
      ? { expectedLocationId, expectedLocationPath, id, revision }
      : null;
  });
  return targets.every(isNotNullish)
    ? okResult({ event, targets })
    : errorResult("invalid_targets");
};
