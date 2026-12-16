// effects: pure
/** The slot locates the control. The database id identifies the row in it. */
import * as v from "valibot";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import { NullableUtcInstantSchema } from "#db/attendees/booking-slot.ts";
import { sameOn } from "#fp";
import {
  NonNegativeIntSchema,
  PositiveIntSchema,
} from "#shared/validation/number.ts";

/** The AUTOINCREMENT id survives a date change but never a delete and re-add. */
export type StoredBooking = ListingAttendeeRow & { readonly id: number };

const isValidReviewRange = ({
  endAt,
  startAt,
}: {
  endAt: string | null;
  startAt: string | null;
}): boolean =>
  startAt === null
    ? endAt === null
    : endAt !== null && Date.parse(endAt) > Date.parse(startAt);

export const BookingReviewSchema = v.pipe(
  v.object({
    endAt: NullableUtcInstantSchema,
    id: PositiveIntSchema,
    quantity: NonNegativeIntSchema,
    startAt: NullableUtcInstantSchema,
  }),
  v.check((review) => isValidReviewRange(review)),
);

export type BookingSnapshot = Readonly<
  v.InferOutput<typeof BookingReviewSchema>
>;

export const bookingSnapshot = (
  row: Pick<StoredBooking, "id" | "start_at" | "end_at" | "quantity">,
): BookingSnapshot => ({
  endAt: row.end_at,
  id: row.id,
  quantity: row.quantity,
  startAt: row.start_at,
});

/** A validation error keeps the original review, even if the row disappeared. */
export const reviewForDisplay = (
  submitted: BookingSnapshot | null,
  live: BookingSnapshot | null,
): BookingSnapshot | null => submitted ?? live;

const sameValues = sameOn<Omit<BookingSnapshot, "id">>(
  "quantity",
  "startAt",
  "endAt",
);

/** Null requests removal. Only an intentional edit needs the exact reviewed row. */
export const bookingEditDecision = (
  reviewed: BookingSnapshot,
  live: BookingSnapshot | null,
  wanted: Omit<BookingSnapshot, "id"> | null,
): "preserve" | "apply" | "conflict" => {
  if (wanted !== null && sameValues(reviewed, wanted)) return "preserve";
  return live !== null && reviewed.id === live.id && sameValues(reviewed, live)
    ? "apply"
    : "conflict";
};
