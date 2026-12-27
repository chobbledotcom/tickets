// effects: pure
import * as v from "valibot";
import type { CamelCased } from "#shared/column-names.ts";
import { StockHoldRowSchema } from "#shared/stock/hold-wire.ts";
import { LOSS_WARNING_KINDS } from "#shared/stock/loss-impact.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  StockAllocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  MAX_STOCK_QUANTITY,
  NonNegativeWholeNumber,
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
const warned = <W extends v.GenericSchema>(warning: W) =>
  v.strictObject({ ...changed.entries, warnings: v.array(warning) });
export const ReturnDestination = v.strictTuple([
  PositiveWholeNumber,
  v.pipe(v.string(), v.nonEmpty()),
]);
const claim = { reservation_id: PositiveWholeNumber, revision: RevisionSchema };
const validDayRange = (firstDay: string | null, lastDay: string | null) =>
  firstDay === null
    ? lastDay === null
    : lastDay === null || firstDay <= lastDay;
const lossOrder = v.pipe(
  v.strictObject({
    ...days,
    id: PositiveWholeNumber,
    quantity: PositiveWholeNumber,
    status: v.picklist(ACTIVE_ALLOCATION_STATUSES),
  }),
  v.check(
    ({ first_day, last_day }) =>
      first_day === null
        ? last_day === null
        : last_day !== null && first_day <= last_day,
    "first_day and last_day must both be set in order or both be null",
  ),
);
const lossHold = v.pipe(
  v.strictObject(
    v.pick(StockHoldRowSchema, [
      "first_day",
      "id",
      "last_day",
      "quantity",
      "revision",
    ]).entries,
  ),
  v.check(
    ({ first_day, last_day }) => first_day <= last_day,
    "first_day must be on or before last_day",
  ),
);
const lossRange = v.pipe(
  v.strictObject({
    ...days,
    after_shortage: PositiveWholeNumber,
    before_shortage: NonNegativeWholeNumber,
    demand: PositiveWholeNumber,
  }),
  v.check(
    ({ first_day, last_day }) => validDayRange(first_day, last_day),
    "Invalid shortage date range",
  ),
);
export const LossWarningSchema = v.strictObject({
  affected_count: PositiveWholeNumber,
  kind: v.picklist(LOSS_WARNING_KINDS),
  sku: v.string(),
});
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

export const MAX_HANDOVER_TARGETS = 100;
export const HandoverActionSchema = v.picklist(["check_out", "return"]);
type HandoverAction = v.InferOutput<typeof HandoverActionSchema>;

export const hasReturnDestinations = (
  action: HandoverAction,
  targets: readonly { readonly destination?: unknown }[],
) =>
  targets.every(
    (row) => (row.destination !== undefined) === (action === "return"),
  );

export const handoverTargetList = <Item extends v.GenericSchema>(item: Item) =>
  v.pipe(v.array(item), v.nonEmpty(), v.maxLength(MAX_HANDOVER_TARGETS));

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
        action: HandoverActionSchema,
        targets: handoverTargetList(target),
      }),
      v.check(
        ({ action, targets }) => hasReturnDestinations(action, targets),
        "Supply a destination for each return and none for checkout.",
      ),
    ),
    responseSchema: warned(v.string()),
    subpath: "reservations/handover",
  },
  markLost: {
    ...command,
    bodySchema: v.strictObject({
      ...owner,
      ...claim,
      preview_token: ReservationReviewKey,
    }),
    conflictSchema: v.strictObject({
      ...rows,
      code: v.picklist(["loss_preview_changed", "refused"]),
      error: v.string(),
    }),
    responseSchema: warned(LossWarningSchema),
    subpath: "reservations/mark-lost",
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
  reviewLoss: {
    ...command,
    bodySchema: v.strictObject({
      ...owner,
      reservation_id: PositiveWholeNumber,
    }),
    responseSchema: v.strictObject({
      affected_holds: v.array(lossHold),
      affected_orders: v.array(lossOrder),
      affected_ranges: v.array(lossRange),
      after_supply: NonNegativeWholeNumber,
      before_supply: PositiveWholeNumber,
      lost_quantity: PositiveWholeNumber,
      past_orders: v.array(lossOrder),
      preview_token: ReservationReviewKey,
      reservation_id: PositiveWholeNumber,
      revision: RevisionSchema,
      sku: v.string(),
      stock_item_id: PositiveWholeNumber,
      undated_orders: v.array(lossOrder),
    }),
    subpath: "reservations/loss-preview",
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
