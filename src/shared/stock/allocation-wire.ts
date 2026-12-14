// effects: pure
/** Wire schemas and HTML form readers for stock allocations. */

import * as v from "valibot";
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
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
import { parseSignedInt } from "#shared/validation/number.ts";

/* jscpd:ignore-start -- static schema declarations */
/** One stock allocation row as the admin API returns it. */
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
  quantity: v.optional(PositiveWholeNumber, UNIT_QUANTITY),
  status: v.optional(
    AllocationCreateStatusSchema,
    ALLOCATION_CREATE_STATUSES[0],
  ),
  stock_item_id: PositiveWholeNumber,
});

/** One required accessory that blocked a kit allocation. */
export const StockAllocationBlockerSchema = v.object({
  available: v.optional(v.number()),
  conflict_day: v.optional(v.nullable(v.string())),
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

/** Convert a validated wire allocation create payload to camelCase input. */
export const allocationCreateFromWire = (
  body: v.InferOutput<typeof CreateStockAllocationBodySchema>,
) => ({
  ...(body.idempotency_key === undefined
    ? {}
    : { idempotencyKey: body.idempotency_key }),
  includeKit: body.include_kit,
  listingAttendeeId: body.listing_attendee_id,
  quantity: body.quantity,
  status: body.status,
  stockItemId: body.stock_item_id,
});

/** Read and validate the HTML Allocate Stock form against the API body schema. */
export const readAllocateStockForm = (
  form: FormParams,
): Result<
  AllocationCoreFields<AllocationCreateStatus> & {
    readonly includeKit: boolean;
  },
  "booking_missing" | "item_missing" | "quantity_invalid" | "status_invalid"
> => {
  const statusRaw = form.getString("status").trim();
  const quantityRaw = form.getString("quantity").trim();
  const parsed = v.safeParse(CreateStockAllocationBodySchema, {
    include_kit:
      form.getString("includeKit") === "true" ||
      form.getString("includeKit") === "1",
    listing_attendee_id: parseSignedInt(form.getString("listingAttendeeId")),
    quantity: quantityRaw === "" ? UNIT_QUANTITY : parseSignedInt(quantityRaw),
    status: statusRaw === "" ? ALLOCATION_CREATE_STATUSES[0] : statusRaw,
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
  const id = parseSignedInt(raw.slice(0, sep));
  const revision = parseSignedInt(raw.slice(sep + 1));
  if (id === null || id < 1 || revision === null || revision < 1) return null;
  return { id, revision };
};

/** Read one or many `id:revision` allocation targets and one event from a
 *  transition form submission. */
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
  const parsed = candidates.map(parseTargetPair);
  if (parsed.some((entry) => entry === null)) {
    return errorResult("invalid_targets");
  }
  return okResult({
    event: eventParsed.output,
    targets: parsed.filter(
      (entry): entry is AllocationTransitionTarget => entry !== null,
    ),
  });
};
