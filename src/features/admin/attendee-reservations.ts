import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import {
  changeReservation,
  reviewReservation,
} from "#db/stock/reservation-command.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { attendeePage } from "#routes/admin/attendee-page.ts";
import { stockPanel } from "#routes/admin/attendee-panels.ts";
import { attendeeFormPost } from "#routes/admin/attendees-route-helpers.ts";
import { singleFields } from "#routes/admin/stock-form-input.ts";
import { notFoundResponse, plainResponse, redirect } from "#routes/response.ts";
import {
  RESERVE_ACTION,
  ReservationForm,
  StockView,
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

const submission = (fields: ReturnType<typeof singleFields>) => {
  if (!fields) return null;
  const { view = "", ...values } = fields;
  const parsed = v.safeParse(ReservationForm, values);
  const selection = v.safeParse(StockView, view);
  if (!parsed.success || !selection.success) return null;
  const command = parsed.output;
  const suffix = selection.output;
  const query = `booking=${command.bookingId}${suffix ? `&${suffix}` : ""}`;
  return { command, query, view: suffix };
};

const saveCommand = (command: Exclude<Submission, { action: "reviewHold" }>) =>
  command.action === "transfer"
    ? ({
        ...transferRequest(command),
        action: RESERVE_ACTION,
        reviewKey: command.reviewKey,
      } as const)
    : command;

export const handleReservation = attendeeFormPost(
  "attendeeStock",
  async (id, session, form) => {
    if (!settingsRead.features.warehouse) return notFoundResponse();
    const input = submission(singleFields(form));
    const reject = (status: number) =>
      attendeePage.renderPage(session, id, "stock", {
        panel: stockPanel(t("stock.booking.conflict")),
        query: new URLSearchParams(input?.query),
        status,
      });
    if (!input) return reject(400);
    const { command, query, view } = input;
    const path = attendeePage.path(id, "stock");
    const back = `${path}?${query}`;
    if (command.action === "reviewHold") {
      const request = transferRequest(command);
      const review = await reviewReservation(id, request, true);
      if (typeof review === "string") return reject(409);
      return attendeePage.renderPage(session, id, "stock", {
        panel: ({ attendee, bookedListings }) => {
          const listing = requiredMapValue(bookedListings, review.listingId);
          return Promise.resolve(
            transferReview(
              { back, path, view },
              attendee.name,
              listing.name,
              command,
              review,
            ),
          );
        },
      });
    }
    const outcome = await changeReservation(id, saveCommand(command));
    if (outcome === "warehouse_disabled")
      return plainResponse(t("stock.hold.error.warehouse_disabled"), 409);
    if (outcome === "refused") return reject(409);
    const { name, root } = outcome;
    const message = t(saved[command.action], { count: root.quantity, name });
    return redirect(back, message, true, {
      formId: "stock-result",
      result: String(root.stockItemId),
    });
  },
);

const saved = {
  cancel: "stock.booking.cancelled",
  reserve: "stock.booking.reserved",
  transfer: "stock.transfer.saved",
} satisfies Record<Exclude<Submission["action"], "reviewHold">, string>;
