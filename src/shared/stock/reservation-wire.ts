// effects: pure
import * as v from "valibot";
import type { CamelCased } from "#shared/column-names.ts";
import { StockAllocationStatusSchema } from "#shared/stock/machines.ts";
import {
  MAX_STOCK_QUANTITY,
  PositiveWholeNumber,
} from "#shared/stock/primitives.ts";
import { RevisionSchema } from "#shared/stock/revision.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";

const owner = {
  attendee_id: PositiveWholeNumber,
  listing_attendee_id: PositiveWholeNumber,
};
const item = {
  quantity: v.pipe(PositiveWholeNumber, v.maxValue(MAX_STOCK_QUANTITY)),
  stock_item_id: PositiveWholeNumber,
};
const days = {
  first_day: v.nullable(IsoDateSchema),
  last_day: v.nullable(IsoDateSchema),
};
const request = v.strictObject({
  ...owner,
  ...item,
  checkout: v.optional(v.boolean()),
  hold: v.optional(
    v.strictObject({ id: PositiveWholeNumber, revision: RevisionSchema }),
  ),
  include_kit: v.boolean(),
});
export const ReservationReviewKey = v.pipe(
  v.string(),
  v.length(44),
  v.base64(),
);
const booking = v.strictObject({
  ...owner,
  date: v.string(),
  end_at: v.nullable(v.string()),
  listing_id: PositiveWholeNumber,
  quantity: PositiveWholeNumber,
  start_at: v.nullable(v.string()),
});
const reservation = v.strictObject({
  ...item,
  ...days,
  id: PositiveWholeNumber,
  listing_attendee_id: PositiveWholeNumber,
  revision: RevisionSchema,
  status: StockAllocationStatusSchema,
});
const rows = { reservations: v.array(reservation) };
const changed = v.strictObject({
  reservations: v.pipe(rows.reservations, v.nonEmpty()),
});
export const ReturnDestination = v.strictTuple([
  PositiveWholeNumber,
  v.pipe(v.string(), v.nonEmpty()),
]);
const claim = { reservation_id: PositiveWholeNumber, revision: RevisionSchema };
const target = v.strictObject({
  ...claim,
  destination: v.optional(ReturnDestination),
  item_revision: RevisionSchema,
});
type Target = v.InferOutput<typeof target>;
export type HandoverTarget = CamelCased<Omit<Target, "destination">> &
  Pick<Target, "destination">;
const command = {
  conflictSchema: v.strictObject({ ...rows, error: v.string() }),
  method: "POST",
} as const;

export const reservationApi = {
  cancelReservation: {
    ...command,
    bodySchema: v.strictObject({ ...owner, ...claim }),
    responseSchema: changed,
    subpath: "reservations/cancel",
  },
  handover: {
    ...command,
    bodySchema: v.pipe(
      v.strictObject({
        ...owner,
        action: v.picklist(["check_out", "return"]),
        targets: v.pipe(v.array(target), v.nonEmpty(), v.maxLength(100)),
      }),
      v.check(
        ({ action, targets }) =>
          targets.every(
            (row) => (row.destination !== undefined) === (action === "return"),
          ),
        "Supply a destination for each return and none for checkout.",
      ),
    ),
    responseSchema: v.strictObject({
      ...changed.entries,
      warnings: v.array(v.string()),
    }),
    subpath: "reservations/handover",
  },
  reservations: {
    method: "GET",
    responseSchema: v.strictObject({ ...rows, bookings: v.array(booking) }),
    subpath: "reservations",
  },
  reserve: {
    ...command,
    bodySchema: v.strictObject({
      ...request.entries,
      review_key: ReservationReviewKey,
    }),
    responseSchema: changed,
    subpath: "reservations",
  },
  reviewReservation: {
    ...command,
    bodySchema: request,
    responseSchema: v.strictObject({
      ...days,
      booking_quantity: PositiveWholeNumber,
      items: v.pipe(
        v.array(v.strictObject({ ...item, sku: v.string() })),
        v.nonEmpty(),
      ),
      listing_id: PositiveWholeNumber,
      review_key: ReservationReviewKey,
    }),
    subpath: "reservations/review",
  },
} as const;
