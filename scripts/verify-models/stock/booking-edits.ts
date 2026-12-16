import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import { lineKeyFromBooking } from "#db/attendees/atomic-update.ts";
import {
  type BookingSnapshot,
  bookingSnapshot,
  reviewForDisplay,
  type StoredBooking,
} from "#db/attendees/booking-review.ts";
import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import { isBookingWriteGuardFailure } from "#db/guarded-writes.ts";
import { PaymentRowsBusyError } from "#db/payment-admit-move.ts";
import type { ParsedAttendeeForm } from "#routes/admin/attendee-form-model.ts";
import { BLANK_CONTACT_INFO } from "#shared/contact-info.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import type { ListingWithCount } from "#types";

/** The row supplies the visible values. The form carries the review separately. */
export type StaleSnapshot = {
  readonly review: BookingSnapshot;
  readonly row: StoredBooking;
};

export const daySpanOf = (row: {
  readonly endAt: string | null;
  readonly startAt: string | null;
}): number => {
  const start = requireValue(row.startAt, "Expected dated booking start");
  const end = requireValue(row.endAt, "Expected dated booking end");
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);
};

export const windowFromRow = (row: StoredBooking) => {
  const startDay = parseDateStringOrThrow(
    requireValue(row.start_at, "Expected start_at").slice(0, 10),
    "guard start",
  );
  const days = daySpanOf(bookingSnapshot(row));
  return { endDay: addDays(startDay, days), startDay };
};

export const desiredFromRow = (
  row: ListingAttendeeRow,
  overrides: Partial<DesiredListingLine>,
): DesiredListingLine => ({
  date: requireValue(row.start_at, "Expected booking start_at").slice(0, 10),
  durationDays: daySpanOf({ endAt: row.end_at, startAt: row.start_at }),
  exists: true,
  key: lineKeyFromBooking(row),
  listingId: row.listing_id,
  packageGroupId: row.package_group_id,
  parentListingId: row.parent_listing_id,
  quantity: row.quantity,
  ...overrides,
});

/** The control drops the submitted review, but keeps the visible quantity. */
export const validationReview = (
  stale: StaleSnapshot,
  live: StoredBooking,
  dropReview: boolean,
): StaleSnapshot => ({
  review: requireValue(
    reviewForDisplay(dropReview ? null : stale.review, bookingSnapshot(live)),
    "The error form has no review",
  ),
  row: stale.row,
});

/** Build the stored row pin carried by the hidden review baseline. */
export const pinnedRowOf = ({ review, row }: StaleSnapshot): StoredBooking => ({
  ...row,
  end_at: review.endAt,
  id: review.id,
  quantity: review.quantity,
  start_at: review.startAt,
});

/** Build a submitted Edit form from `stale` with visible `quantity` and hidden `stale.review`. */
export const reviewedEditForm = (
  stale: StaleSnapshot,
  listing: ListingWithCount,
  live: StoredBooking,
  quantity: number,
  name = "Alice Corrected",
): ParsedAttendeeForm => ({
  ...BLANK_CONTACT_INFO,
  dayCount: daySpanOf({ endAt: stale.row.end_at, startAt: stale.row.start_at }),
  lines: [
    {
      error: null,
      existingBooking: live,
      key: lineKeyFromBooking(stale.row),
      listing,
      listingId: stale.row.listing_id,
      noQuantity: false,
      packageGroupId: stale.row.package_group_id,
      packagePrice: null,
      parentListingId: stale.row.parent_listing_id,
      priceRaw: "",
      quantity,
      reviewed: stale.review,
    },
  ],
  name,
  returnUrl: "",
  startDate: requireValue(stale.row.start_at, "Expected start_at").slice(0, 10),
  statusId: null,
});

/** A slot can match even after another row takes its place. */
export const reviewFields = (
  stale: StaleSnapshot | null,
  live:
    | {
        readonly id: number;
        readonly listingId: number;
        readonly startAt: string | null;
        readonly parentListingId: number;
        readonly packageGroupId: number;
      }
    | undefined,
) => ({
  SameRow: live !== undefined && stale?.review.id === live.id,
  SameSlot:
    live !== undefined &&
    stale !== null &&
    lineKeyFromBooking(stale.row) ===
      bookingSlotKey(
        live.listingId,
        live.startAt,
        live.parentListingId,
        live.packageGroupId,
      ),
  StaleDays: stale === null ? 0 : daySpanOf(stale.review),
  StaleQty: stale?.review.quantity ?? 0,
});

/** Only the deliberate booking guard can count as a stale write. */
export const runGuardedMove = async (
  run: () => Promise<unknown>,
  staleBatch = false,
): Promise<Result<unknown, string>> => {
  try {
    await run();
  } catch (error) {
    if (staleBatch && isBookingWriteGuardFailure(error))
      return errorResult("stale");
    if (error instanceof PaymentRowsBusyError) return errorResult(error.name);
    throw error;
  }
  return okResult(undefined);
};
