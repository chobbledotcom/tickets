import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import { handOver } from "#db/stock/handover.ts";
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
  type HandoverCommand,
  RESERVE_ACTION,
  ReservationForm,
  StockView,
} from "#shared/stock/booking-availability.ts";
import { todayDateInTz } from "#shared/timezone.ts";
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

type SaveCommand = Exclude<
  Submission,
  HandoverCommand | { action: "reviewHold" }
>;

const saveCommand = (command: SaveCommand) =>
  command.action === "transfer"
    ? ({
        ...transferRequest(command),
        action: RESERVE_ACTION,
        reviewKey: command.reviewKey,
      } as const)
    : command;

const save = async (
  id: number,
  command: SaveCommand | HandoverCommand,
  path: string,
  back: string,
) => {
  const showChange = (
    root: { lastDay: string | null; stockItemId: number },
    message: string,
  ) => {
    const past =
      root.lastDay !== null &&
      root.lastDay < todayDateInTz(settingsRead.timezone);
    return redirect(past ? path : back, message, true, {
      formId: past ? `stock-handover-${command.bookingId}` : "stock-result",
      result: String(root.stockItemId),
    });
  };
  if (command.action === "check_out" || command.action === "return") {
    const outcome = await handOver(id, command.bookingId, command.action, [
      command,
    ]);
    if (typeof outcome === "string") return outcome;
    const { name, root, warnings } = outcome;
    const confirmation =
      command.action === "check_out"
        ? t("stock.custody.out", { name })
        : t("stock.custody.back", { bin: command.destination[1], name });
    const message = warnings.length
      ? `${confirmation} ${t("stock.custody.warning", { paths: warnings.join(", ") })}`
      : confirmation;
    return showChange(root, message);
  }
  const outcome = await changeReservation(id, saveCommand(command));
  if (typeof outcome === "string") return outcome;
  const { name, root } = outcome;
  return showChange(
    root,
    t(confirmationKey(command), { count: root.quantity, name }),
  );
};

export const handleReservation = attendeeFormPost(
  "attendeeStock",
  async (id, session, form) => {
    if (!settingsRead.features.warehouse) return notFoundResponse();
    const input = submission(singleFields(form));
    const reject = (status: number, message = t("stock.booking.conflict")) =>
      attendeePage.renderPage(session, id, "stock", {
        panel: stockPanel(message),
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
    const outcome = await save(id, command, path, back);
    if (outcome === "warehouse_disabled")
      return plainResponse(t("stock.hold.error.warehouse_disabled"), 409);
    if (outcome === "refused")
      return reject(
        409,
        "itemRevision" in command ? t("stock.custody.conflict") : undefined,
      );
    return outcome;
  },
);

const saved = {
  cancel: "stock.booking.cancelled",
  reserve: "stock.booking.reserved",
  transfer: "stock.transfer.saved",
} satisfies Record<SaveCommand["action"], string>;

const confirmationKey = (command: SaveCommand) =>
  command.action === RESERVE_ACTION && command.checkout
    ? "stock.custody.direct"
    : saved[command.action];
