import { withTransaction } from "#db/client.ts";
import { commitReviewedStockAssignment } from "#db/stock/allocations/writes.ts";
import { planApprovalInputFrom } from "#db/stock/forecast/plan-approve.ts";
import { readForecastSnapshotOn } from "#db/stock/forecast/reads.ts";
import { bookDailySlot } from "#scripts/verify-models/stock/booking-setup.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  type StockCommandReceipt,
  stockCommandOutcome,
} from "#shared/stock/allocations/outcome.ts";
import type { ApproveStockPlanCommand } from "#shared/stock/plan/result.ts";
import { buildGroupReviewFacts } from "#shared/stock/plan/review.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { JUNE_FRI } from "#test-utils/stock-fixtures.ts";

export type AllocSlotId = 1 | 2 | 3;

export const REVIEWED_KEY = "tla-reviewed-reserve";
export const TRANSFER_KEY = "tla-slot-1-transfer";

type OrderSlots = {
  readonly attendees: readonly [0, number, number, number];
  readonly slots: readonly [0, number, number, number];
};

/** Use the same Friday review for refusal, approval and replay. */
export const buildPlanCommand = async (
  { slots, bulkId }: OrderSlots & { readonly bulkId: number },
  idempotencyKey: string,
): Promise<ApproveStockPlanCommand> => {
  const [, ...bookingIds] = slots;
  const today = JUNE_FRI.startDay;
  const snapshot = await withTransaction((tx) =>
    readForecastSnapshotOn(tx, { extraBookingIds: bookingIds, today }),
  );
  return {
    bookingIds,
    idempotencyKey,
    picks: bookingIds.map((listingAttendeeId) => ({
      listingAttendeeId,
      quantity: 1,
      stockItemId: bulkId,
    })),
    review: buildGroupReviewFacts(planApprovalInputFrom(snapshot, today)),
  };
};

/* jscpd:ignore-start -- static data, not code */
const SLOT_DATES = {
  1: { date: "2026-06-13", durationDays: 1, endDay: "2026-06-14" },
  2: { date: "2026-06-13", durationDays: 2, endDay: "2026-06-15" },
  3: { date: "2026-06-14", durationDays: 1, endDay: "2026-06-15" },
} as const;
/* jscpd:ignore-end */

export const bookOrderSlots = async (
  listingId: number,
): Promise<OrderSlots> => {
  const bookSlot = (slot: AllocSlotId, name: string) =>
    bookDailySlot(listingId, { ...SLOT_DATES[slot], name });
  const s1 = await bookSlot(1, "alice");
  const s2 = await bookSlot(2, "carol");
  const s3 = await bookSlot(3, "dave");
  return {
    attendees: [0, s1.attendeeId, s2.attendeeId, s3.attendeeId] as const,
    slots: [0, s1.bookingId, s2.bookingId, s3.bookingId] as const,
  };
};

type ReviewedRequest =
  | { readonly kind: "assign" }
  | {
      readonly kind: "transfer_hold";
      readonly holdId: number;
      readonly holdRevision: number;
      readonly includeKit: boolean;
      readonly keyed: boolean;
      readonly revision: number;
    };

/** Observe the same reviewed command before and after cancellation. */
export const sendReviewed = async (
  orders: OrderSlots,
  stockItemId: number,
  slot: AllocSlotId,
  request: ReviewedRequest,
): Promise<Result<unknown, string>> => {
  const dates = SLOT_DATES[slot];
  const common = {
    attendeeId: orders.attendees[slot],
    expectedDates: {
      endDay: parseDateStringOrThrow(dates.endDay, "slot end"),
      startDay: parseDateStringOrThrow(dates.date, "slot start"),
    },
    expectedOrderQuantity: 1,
    listingAttendeeId: orders.slots[slot],
    quantity: 1,
    stockItemId,
  };
  const result = await commitReviewedStockAssignment(
    request.kind === "transfer_hold"
      ? {
          ...common,
          holdId: request.holdId,
          holdRevision: request.holdRevision,
          idempotencyKey: request.keyed ? TRANSFER_KEY : crypto.randomUUID(),
          includeKit: request.includeKit,
          kind: request.kind,
          revision: request.revision,
        }
      : {
          ...common,
          idempotencyKey: REVIEWED_KEY,
          includeKit: false,
          kind: request.kind,
          status: "reserved",
        },
  );
  if (!result.ok) return errorResult(result.error.code);
  return reportedOutcome({ kind: request.kind, result: result.value });
};

const countsOf = (values: ReadonlyMap<string, number>) =>
  Array.from(values, ([status, count]) => `${status}:${count}`)
    .toSorted()
    .join(",");

export const reportedOutcome = (
  receipt: StockCommandReceipt,
): Result<unknown, string> => {
  const outcome = stockCommandOutcome(receipt);
  switch (outcome.kind) {
    case "committed":
      return okResult(outcome);
    case "replayed": {
      const extra = outcome.accessories.size
        ? `_${countsOf(outcome.accessories)}`
        : "";
      return errorResult(
        `replayed_${outcome.action}_${outcome.status}${extra}`,
      );
    }
    case "replayed_plan":
      return errorResult(`replayed_plan_${countsOf(outcome.assignments)}`);
  }
};
