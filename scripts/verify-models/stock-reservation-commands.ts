import { assertRejects } from "@std/assert";
import { sql } from "#db/sql.ts";
import { createStockHold } from "#db/stock/holds.ts";
import {
  changeReservation,
  reservationKey,
  reviewReservation,
} from "#db/stock/reservation-command.ts";
import { requireSuccess } from "#shared/result.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import { withDbFault } from "#test-utils/db-fault.ts";

type Version = { id: number; revision: number };

export const reservationVerdict = async (
  ...args: Parameters<typeof changeReservation>
) => {
  const result = await changeReservation(...args);
  return typeof result === "string" ? result : "written";
};

export const cancel = (
  attendeeId: number,
  claim: Version,
  bookingId = attendeeId,
) =>
  reservationVerdict(attendeeId, {
    action: "cancel",
    bookingId,
    reservationId: claim.id,
    revision: claim.revision,
  });

export const holdLamps = async (lamp: Version, quantity: number) => {
  const result = await createStockHold({
    heldFor: "Stage",
    idempotencyKey: "stage-lamps",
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
  { id, revision }: Version,
  quantity: number,
) => {
  const request = {
    bookingId,
    hold: { id, revision },
    includeKit: true,
    quantity,
    stockItemId,
  };
  const review = await reviewReservation(bookingId, request);
  if (typeof review === "string") return review;
  return reservationVerdict(bookingId, {
    ...request,
    action: "reserve",
    reviewKey: review.reviewKey,
  });
};

/** Fail the final write only after the transaction has both reservations. */
export const failTransferWrite = async (send: () => Promise<string>) => {
  await withDbFault(
    sql`CREATE TRIGGER fail_stock_transfer BEFORE UPDATE OF outcome ON stock_holds
        WHEN NEW.outcome = 'transferred' AND
          (SELECT COUNT(*) FROM stock_allocations AS allocation
           WHERE allocation.status = 'reserved' AND allocation.listing_attendee_id =
             (SELECT root.listing_attendee_id FROM stock_allocations AS root
              WHERE root.id = NEW.allocation_id)) = 2
        BEGIN SELECT RAISE(ABORT, 'hold transfer failed'); END`,
    "fail_stock_transfer",
    () => assertRejects(send, Error, "hold transfer failed"),
  );
  return "aborted";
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
  const day = parseDateStringOrThrow("2026-03-01", "reservation day");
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
