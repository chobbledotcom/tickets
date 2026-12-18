// effects: pure
/** Wire schemas, domain result variants, and exhaustive presentation keys for
 *  cross-order stock feasibility planning and atomic plan approval. */

import * as v from "valibot";
import { camelCaseKeys } from "#shared/column-names.ts";
import type { BookingWindow } from "#shared/stock/allocations/rules.ts";
import {
  DatedWindowSchema,
  ReviewedDatesSchema,
  StockAllocationRowSchema,
} from "#shared/stock/allocations/wire.ts";
import {
  type DemandBooking,
  type DemandLink,
  StockResourceKindSchema,
} from "#shared/stock/forecast/demand.ts";
import {
  type StockAllocationStatus,
  StockAllocationStatusSchema,
  type StockItemStatus,
  StockItemStatusSchema,
} from "#shared/stock/machines.ts";
import {
  IdempotencyKeySchema,
  NonNegativeWholeNumber,
  PositiveWholeNumber,
  type TrackingMode,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import { serializeWire } from "#shared/stock/wire.ts";
import {
  type DateString,
  IsoDateSchema,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { kindObject } from "#shared/validation/kind.ts";

/* jscpd:ignore-start -- static schema declarations */
/** One proposed new stock assignment for a booking line and physical item. */
export const ProposedPickSchema = v.strictObject({
  listing_attendee_id: PositiveWholeNumber,
  quantity: PositiveWholeNumber,
  stock_item_id: PositiveWholeNumber,
});

/** Outcome of solving one connected group of outstanding orders. */
export const PlanResultSchema = v.variant("kind", [
  v.strictObject({
    kind: v.literal("suggested"),
    picks: v.pipe(v.array(ProposedPickSchema), v.minLength(1)),
  }),
  v.strictObject({
    day: IsoDateSchema,
    kind: v.literal("short"),
    missing: PositiveWholeNumber,
    resource_id: PositiveWholeNumber,
    resource_kind: StockResourceKindSchema,
  }),
  kindObject("incompatible"),
  kindObject("not_verified"),
]);

/** Why a tempting alternative pool member was not proposed for an order. */
export const PlanConstraintReasonSchema = v.picklist([
  "accessory_shortage",
  "claimed_by_order",
  "manual_hold",
  "out_of_service",
]);

/** One constraint note explaining why a pool alternative was ruled out. */
export const PlanConstraintNoteSchema = v.strictObject({
  blocking_listing_attendee_id: v.nullable(PositiveWholeNumber),
  blocking_sku: v.nullable(v.string()),
  listing_attendee_id: PositiveWholeNumber,
  reason: PlanConstraintReasonSchema,
  sku: v.string(),
  stock_item_id: PositiveWholeNumber,
});

/** Canonical reviewed facts of a planning group verified on approval. */
export const PlanReviewSnapshotSchema = v.strictObject({
  allocations: v.array(
    v.strictObject({
      id: PositiveWholeNumber,
      listing_attendee_id: PositiveWholeNumber,
      quantity: PositiveWholeNumber,
      revision: RevisionSchema,
      status: StockAllocationStatusSchema,
      stock_item_id: PositiveWholeNumber,
      window: ReviewedDatesSchema,
    }),
  ),
  bookings: v.pipe(
    v.array(
      v.strictObject({
        attendee_id: PositiveWholeNumber,
        listing_attendee_id: PositiveWholeNumber,
        listing_id: PositiveWholeNumber,
        quantity: PositiveWholeNumber,
        refunded: v.boolean(),
        window: DatedWindowSchema,
      }),
    ),
    v.minLength(1),
  ),
  holds: v.array(
    v.strictObject({
      quantity: PositiveWholeNumber,
      stock_item_id: PositiveWholeNumber,
      window: DatedWindowSchema,
    }),
  ),
  item_links: v.array(
    v.strictObject({
      listing_id: PositiveWholeNumber,
      quantity_required: PositiveWholeNumber,
      stock_item_id: PositiveWholeNumber,
    }),
  ),
  items: v.array(
    v.strictObject({
      id: PositiveWholeNumber,
      pool_id: v.nullable(PositiveWholeNumber),
      quantity: NonNegativeWholeNumber,
      revision: RevisionSchema,
      sku: v.pipe(v.string(), v.minLength(1)),
      status: StockItemStatusSchema,
      tracking_mode: TrackingModeSchema,
    }),
  ),
  kit_links: v.array(
    v.strictObject({
      accessory_item_id: PositiveWholeNumber,
      parent_item_id: PositiveWholeNumber,
      quantity_required: PositiveWholeNumber,
      required_in_kit: v.boolean(),
    }),
  ),
  pool_links: v.array(
    v.strictObject({
      listing_id: PositiveWholeNumber,
      pool_id: PositiveWholeNumber,
      quantity_required: PositiveWholeNumber,
    }),
  ),
  today: IsoDateSchema,
});

/** One connected planning group embedded once at the top level of Forecast. */
export const ForecastPlanGroupSchema = v.strictObject({
  booking_ids: v.pipe(v.array(PositiveWholeNumber), v.minLength(1)),
  dates: v.pipe(v.array(IsoDateSchema), v.minLength(1)),
  group_id: v.pipe(v.string(), v.minLength(1)),
  notes: v.array(PlanConstraintNoteSchema),
  result: PlanResultSchema,
  review: v.nullable(PlanReviewSnapshotSchema),
});

/** Request body for `POST /api/admin/warehouse/forecast/approve`. */
export const ApproveStockPlanBodySchema = v.strictObject({
  booking_ids: v.pipe(v.array(PositiveWholeNumber), v.minLength(1)),
  idempotency_key: IdempotencyKeySchema,
  picks: v.pipe(v.array(ProposedPickSchema), v.minLength(1)),
  review: PlanReviewSnapshotSchema,
});

/** One drift difference between reviewed plan facts and live facts. */
export const PlanChangeDiffKindSchema = v.picklist([
  "allocation_changed",
  "booking_changed",
  "hold_changed",
  "item_changed",
  "link_changed",
]);

export const PlanChangeDiffSchema = v.strictObject({
  detail: v.string(),
  kind: PlanChangeDiffKindSchema,
});

/** Response envelope for `POST /api/admin/warehouse/forecast/approve`. */
export const ApproveStockPlanResponseSchema = v.object({
  allocations: v.array(StockAllocationRowSchema),
  replayed: v.boolean(),
});

/** 409 conflict body for `POST /api/admin/warehouse/forecast/approve`. */
export const ApproveStockPlanConflictSchema = v.variant("code", [
  v.object({
    code: v.literal("plan_changed"),
    diffs: v.array(PlanChangeDiffSchema),
    error: v.string(),
  }),
  v.object({
    code: v.picklist([
      "idempotency_conflict",
      "invalid_plan",
      "warehouse_disabled",
    ]),
    error: v.string(),
  }),
]);

/** Exhaustive locale key for each planner outcome kind. */
export const PLAN_STATUS_KEYS = {
  incompatible: "stock.plan.status.no_combination",
  not_verified: "stock.plan.status.check_manually",
  short: "stock.plan.status.stock_short",
  suggested: "stock.plan.status.review_suggestion",
} as const satisfies Record<PlanResult["kind"], string>;

/** Exhaustive locale key for each alternative-exclusion explanation. */
export const PLAN_NOTE_KEYS = {
  accessory_shortage: "stock.plan.note.accessory_shortage",
  claimed_by_order: "stock.plan.note.claimed_by_order",
  manual_hold: "stock.plan.note.manual_hold",
  out_of_service: "stock.plan.note.out_of_service",
} as const satisfies Record<PlanConstraintReason, string>;

/** Exhaustive locale key for each review drift category. */
export const PLAN_DIFF_KEYS = {
  allocation_changed: "stock.plan.diff.allocation_changed",
  booking_changed: "stock.plan.diff.booking_changed",
  hold_changed: "stock.plan.diff.hold_changed",
  item_changed: "stock.plan.diff.item_changed",
  link_changed: "stock.plan.diff.link_changed",
} as const satisfies Record<PlanChangeDiff["kind"], string>;
/* jscpd:ignore-end */

type PlanResult = v.InferOutput<typeof PlanResultSchema>;
export type PlanConstraintReason = v.InferOutput<
  typeof PlanConstraintReasonSchema
>;
export type PlanChangeDiff = v.InferOutput<typeof PlanChangeDiffSchema>;
type PlanReviewSnapshotWire = v.InferOutput<typeof PlanReviewSnapshotSchema>;

/** Internal camelCase pick matching `ProposedPickSchema`. */
export type ProposedPick = {
  readonly listingAttendeeId: number;
  readonly quantity: number;
  readonly stockItemId: number;
};

/** Internal camelCase planner result matching `PlanResultSchema`. */
export type StockPlanResult =
  | { readonly kind: "suggested"; readonly picks: readonly ProposedPick[] }
  | {
      readonly day: DateString;
      readonly kind: "short";
      readonly missing: number;
      readonly resourceId: number;
      readonly resourceKind: "item" | "pool";
    }
  | { readonly kind: "incompatible" }
  | { readonly kind: "not_verified" };

/** @unread-fields external-output: serialized by wireStockForecast. */
export type PlanConstraintNote = {
  readonly blockingListingAttendeeId: number | null;
  readonly blockingSku: string | null;
  readonly listingAttendeeId: number;
  readonly reason: PlanConstraintReason;
  readonly sku: string;
  readonly stockItemId: number;
};

/** Dated customer booking line eligible for cross-order planning and review. */
export type PlanBooking = DemandBooking & {
  readonly attendeeId: number;
  readonly window: NonNullable<BookingWindow>;
};

/**
 * Canonical review facts compared at plan approval time (stable ID order).
 * @unread-fields external-output: the review retains the revisions that
 *   Forecast reports, but a revision alone does not change a decision.
 */
export type PlanReviewFacts = {
  readonly allocations: readonly {
    readonly id: number;
    readonly listingAttendeeId: number;
    readonly quantity: number;
    readonly revision: number;
    readonly status: StockAllocationStatus;
    readonly stockItemId: number;
    readonly window: BookingWindow;
  }[];
  readonly bookings: readonly PlanBooking[];
  readonly holds: readonly {
    readonly quantity: number;
    readonly stockItemId: number;
    readonly window: NonNullable<BookingWindow>;
  }[];
  readonly itemLinks: readonly DemandLink<"stockItemId">[];
  readonly items: readonly {
    readonly id: number;
    readonly poolId: number | null;
    readonly quantity: number;
    readonly revision: number;
    readonly sku: string;
    readonly status: StockItemStatus;
    readonly trackingMode: TrackingMode;
  }[];
  readonly kitLinks: readonly {
    readonly accessoryItemId: number;
    readonly parentItemId: number;
    readonly quantityRequired: number;
    readonly requiredInKit: boolean;
  }[];
  readonly poolLinks: readonly DemandLink<"poolId">[];
  readonly today: DateString;
};

/** Internal camelCase connected group matching `ForecastPlanGroupSchema`. */
export type ForecastPlanGroup = {
  readonly bookingIds: readonly number[];
  readonly dates: readonly DateString[];
  readonly groupId: string;
  readonly notes: readonly PlanConstraintNote[];
  readonly result: StockPlanResult;
  readonly review: PlanReviewFacts | null;
};

/** Parsed approval command ready for the transactional writer. */
export type ApproveStockPlanCommand = {
  readonly bookingIds: readonly number[];
  readonly idempotencyKey: string;
  readonly picks: readonly ProposedPick[];
  readonly review: PlanReviewFacts;
};

const reviewWindow = (window: v.InferOutput<typeof DatedWindowSchema>) => ({
  endDay: parseDateStringOrThrow(window.end_day, "review end_day"),
  startDay: parseDateStringOrThrow(window.start_day, "review start_day"),
});

const datedReviewRow = <
  Row extends { readonly window: v.InferOutput<typeof DatedWindowSchema> },
>({
  window,
  ...fields
}: Row) => ({
  ...camelCaseKeys(fields),
  window: reviewWindow(window),
});

/** Convert validated wire review snapshot into internal camelCase facts. */
export const planReviewFromWire = (
  wire: PlanReviewSnapshotWire,
): PlanReviewFacts => ({
  allocations: wire.allocations.map((row) => ({
    ...camelCaseKeys(row),
    window: row.window === null ? null : reviewWindow(row.window),
  })),
  bookings: wire.bookings.map(datedReviewRow),
  holds: wire.holds.map(datedReviewRow),
  itemLinks: wire.item_links.map(camelCaseKeys),
  items: wire.items.map(camelCaseKeys),
  kitLinks: wire.kit_links.map(camelCaseKeys),
  poolLinks: wire.pool_links.map(camelCaseKeys),
  today: parseDateStringOrThrow(wire.today, "review today"),
});

/** Convert a camelCase plan approval command into the strict wire body. */
export const wireApproveStockPlanBody = serializeWire(
  ApproveStockPlanBodySchema,
);

/** Convert a validated approval wire body into an `ApproveStockPlanCommand`. */
export const approveStockPlanCommandFromWire = (
  body: v.InferOutput<typeof ApproveStockPlanBodySchema>,
): ApproveStockPlanCommand => ({
  bookingIds: body.booking_ids,
  idempotencyKey: body.idempotency_key,
  picks: body.picks.map(camelCaseKeys),
  review: planReviewFromWire(body.review),
});

/** Canonical stable ID for a connected group of booking lines. */
export const planGroupId = (bookingIds: readonly number[]): string =>
  `plan-${bookingIds.toSorted((a, b) => a - b).join("-")}`;

/** Locale key for non-drift plan approval failures. */
export const planApprovalErrorKey = (
  code: "idempotency_conflict" | "invalid_plan" | "warehouse_disabled",
): string => {
  if (code === "idempotency_conflict") {
    return "stock.plan.error.idempotency_conflict";
  }
  return code === "warehouse_disabled"
    ? "stock.allocation.error.warehouse_disabled"
    : "stock.plan.error.invalid";
};

/** Sort proposed picks in canonical `(listingAttendeeId, stockItemId)` order. */
export const sortProposedPicks = (
  picks: readonly ProposedPick[],
): readonly ProposedPick[] =>
  picks.toSorted(
    (a, b) =>
      a.listingAttendeeId - b.listingAttendeeId ||
      a.stockItemId - b.stockItemId,
  );
