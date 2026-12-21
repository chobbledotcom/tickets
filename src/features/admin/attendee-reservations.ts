import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import {
  changeReservation,
  reviewReservation,
} from "#db/stock/reservation-command.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { attendeePage, stockPanel } from "#routes/admin/attendee-page.ts";
import { attendeeFormPost } from "#routes/admin/attendees-route-helpers.ts";
import { singleFields } from "#routes/admin/stock-form-input.ts";
import { notFoundResponse, plainResponse, redirect } from "#routes/response.ts";
import {
  RESERVE_ACTION,
  ReservationForm,
} from "#shared/stock/booking-availability.ts";
import { transferReview } from "#templates/admin/attendee-transfer.tsx";

type Submission = v.InferOutput<typeof ReservationForm>;

const transferRequest = ({
  bookingId,
  holdId,
  holdRevision,
  includeKit,
  quantity,
  stockItemId,
}: Extract<Submission, { holdId: number }>) => ({
  bookingId,
  hold: { id: holdId, revision: holdRevision },
  includeKit,
  quantity,
  stockItemId,
});

export const handleReservation = attendeeFormPost(
  "attendeeStock",
  async (id, session, form) => {
    if (!settingsRead.features.warehouse) return notFoundResponse();
    const reject = (status: number) =>
      attendeePage.renderPage(session, id, "stock", {
        panel: stockPanel(t("stock.booking.conflict")),
        status,
      });
    const parsed = v.safeParse(ReservationForm, singleFields(form));
    if (!parsed.success) return reject(400);
    const command = parsed.output;
    if (command.action === "reviewHold") {
      const request = transferRequest(command);
      const review = await reviewReservation(id, request, true);
      if (typeof review === "string") return reject(409);
      return attendeePage.renderPage(session, id, "stock", {
        panel: ({ attendee, bookedListings }, { tabHref }) => {
          const listing = requiredMapValue(bookedListings, review.listingId);
          return Promise.resolve(
            transferReview(
              tabHref("stock"),
              attendee.name,
              listing.name,
              command,
              review,
            ),
          );
        },
      });
    }
    const outcome = await changeReservation(
      id,
      command.action === "transfer"
        ? {
            ...transferRequest(command),
            action: RESERVE_ACTION,
            reviewKey: command.reviewKey,
          }
        : command,
    );
    if (outcome === "warehouse_disabled")
      return plainResponse(t("stock.hold.error.warehouse_disabled"), 409);
    if (outcome === "refused") return reject(409);
    return redirect(
      attendeePage.path(id, "stock"),
      t(saved[command.action]),
      true,
    );
  },
);

const saved = {
  cancel: "stock.booking.cancelled",
  reserve: "stock.booking.reserved",
  transfer: "stock.transfer.saved",
} satisfies Record<Exclude<Submission["action"], "reviewHold">, string>;
