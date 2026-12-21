import { createStockHold } from "#db/stock/holds.ts";
import {
  changeReservation,
  reservationKey,
  reviewReservation,
} from "#db/stock/reservation-command.ts";
import { requireSuccess } from "#shared/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";

type Version = { id: number; revision: number };

export const reservationVerdict = async (
  ...args: Parameters<typeof changeReservation>
) => {
  const result = await changeReservation(...args);
  return typeof result === "string" ? result : "written";
};

export const cancel = (bookingId: number, claim: Version) =>
  reservationVerdict(bookingId, {
    action: "cancel",
    bookingId,
    reservationId: claim.id,
    revision: claim.revision,
  });

export const holdLamps = async (lamp: Version, quantity: number) => {
  const result = await createStockHold({
    heldFor: "Stage",
    idempotencyKey: "model-lamps",
    lastDay: "2099-01-01",
    quantity,
    revision: lamp.revision,
    stockItemId: lamp.id,
  });
  requireSuccess(result);
  return "written";
};

export const transferKit = async (
  bookingId: number,
  stockItemId: number,
  hold: Version,
  quantity: number,
) => {
  const request = { bookingId, hold, includeKit: true, quantity, stockItemId };
  const review = await reviewReservation(bookingId, request);
  if (typeof review === "string") return review;
  return reservationVerdict(bookingId, {
    ...request,
    action: "reserve",
    reviewKey: review.reviewKey,
  });
};

/** The key covers every required part even for a request for the item alone. */
export const reserve = (
  bookingId: number,
  item: Version,
  needed: boolean,
  quantity = 1,
  parts: Parameters<typeof reservationKey>[1] = [],
  kit = false,
) => {
  const day = parseDateStringOrThrow("2027-01-01", "model day");
  const reserveKey = reservationKey(
    {
      attendeeId: bookingId,
      bookingId,
      date: "",
      endAt: null,
      listingId: 1,
      quantity: 1,
      startAt: null,
      window: { day, firstDay: null, lastDay: null },
    },
    [{ id: item.id, quantity: 1, revision: item.revision }, ...parts],
    needed,
  );
  return {
    action: "reserve",
    bookingId,
    quantity,
    reserveKey,
    stockItemId: item.id,
    ...(kit ? { includeKit: "1" as const } : {}),
  } as const;
};
