import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import { handOver } from "#db/stock/handover.ts";
import { markLost, reviewLossForPage } from "#db/stock/loss.ts";
import {
  changeReservation,
  reviewReservation,
} from "#db/stock/reservation-command.ts";
import { plainResponse, redirect } from "#features/http/response.ts";
import { singleFields } from "#features/stock/form-input.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import type { FlashLevel } from "#shared/flash/fields.ts";
import {
  type BulkHandoverCommand,
  type DeliveryStockForm,
  type HandoverCommand,
  handoverEventAndTargets,
  type LossCommand,
  RESERVE_ACTION,
  ReservationForm,
  StockView,
} from "#shared/stock/booking-availability.ts";
import type { LossWarning } from "#shared/stock/loss-impact.ts";
import { todayDateInTz } from "#shared/timezone/index.ts";
import { lossReview } from "./loss.tsx";
import { attendeePage } from "./page.ts";
import { stockPanel } from "./panels.ts";
import { attendeeFormPost } from "./route-helpers.ts";
import { transferReview } from "./transfer.tsx";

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
  HandoverCommand | BulkHandoverCommand | LossCommand | { action: "reviewHold" }
>;

const lossWarningMessage = (warning: LossWarning): string =>
  warning.kind === "unit_future_reservations"
    ? t("stock.loss.warning.unit", {
        count: warning.affectedCount,
        sku: warning.sku,
      })
    : t("stock.loss.warning.bulk", {
        count: warning.affectedCount,
        sku: warning.sku,
      });

const saveCommand = (command: SaveCommand) =>
  command.action === "transfer"
    ? ({
        ...transferRequest(command),
        action: RESERVE_ACTION,
        reviewKey: command.reviewKey,
      } as const)
    : command;

type SavedRoot = { lastDay: string | null; stockItemId: number };

const showSavedChange = (
  bookingId: number,
  path: string,
  back: string,
  root: SavedRoot,
  message: string,
  level?: FlashLevel,
) => {
  const past =
    root.lastDay !== null &&
    root.lastDay < todayDateInTz(settingsRead.timezone);
  const result =
    level === "warning" && !root.stockItemId
      ? undefined
      : String(root.stockItemId);
  return redirect(past ? path : back, message, true, {
    formId: past ? `stock-handover-${bookingId}` : "stock-result",
    ...(level ? { level } : {}),
    ...(result ? { result } : {}),
  });
};

const handoverConfirmation = (
  command:
    | HandoverCommand
    | BulkHandoverCommand
    | v.InferOutput<typeof DeliveryStockForm>,
  name: string,
): string => {
  if (command.action === "bulk_handover") {
    return t(
      command.event === "check_out"
        ? "stock.custody.bulk_out"
        : "stock.custody.bulk_back",
      { count: command.targets.length },
    );
  }
  return command.action === "check_out"
    ? t("stock.custody.out", { name })
    : t("stock.custody.back", { bin: command.destination[1], name });
};

export const handoverFlashMessage = (
  command: Parameters<typeof handoverConfirmation>[0],
  name: string,
  warnings: readonly string[],
): string => {
  const confirmation = handoverConfirmation(command, name);
  return warnings.length
    ? `${confirmation} ${t("stock.custody.warning", { paths: warnings.join(", ") })}`
    : confirmation;
};

const saveHandover = async (
  id: number,
  command: HandoverCommand | BulkHandoverCommand,
  path: string,
  back: string,
) => {
  const { event, isBulk, targets } = handoverEventAndTargets(command);
  const outcome = await handOver(id, command.bookingId, event, targets);
  if (typeof outcome === "string") return outcome;
  const { name, root, warnings } = outcome;
  const message = handoverFlashMessage(command, name, warnings);
  const targetRoot =
    isBulk && warnings.length > 0 ? { ...root, stockItemId: 0 } : root;
  return showSavedChange(
    command.bookingId,
    path,
    back,
    targetRoot,
    message,
    warnings.length ? "warning" : undefined,
  );
};

const save = async (
  id: number,
  command: SaveCommand | HandoverCommand | BulkHandoverCommand,
  path: string,
  back: string,
) => {
  if (
    command.action === "check_out" ||
    command.action === "return" ||
    command.action === "bulk_handover"
  ) {
    return saveHandover(id, command, path, back);
  }
  const outcome = await changeReservation(id, saveCommand(command));
  if (typeof outcome === "string") return outcome;
  const { name, root } = outcome;
  return showSavedChange(
    command.bookingId,
    path,
    back,
    root,
    t(confirmationKey(command), { count: root.quantity, name }),
  );
};

const handleLoss = async (
  session: Parameters<typeof attendeePage.renderPage>[0],
  id: number,
  command: LossCommand,
  ctx: { back: string; path: string; view: string },
  reject: (status: number, message?: string) => Promise<Response>,
) => {
  const showPanel = (
    preview: Awaited<ReturnType<typeof reviewLossForPage>>,
    status = 200,
    error?: string,
  ) =>
    preview === "refused"
      ? reject(409, t("stock.custody.conflict"))
      : attendeePage.renderPage(session, id, "stock", {
          panel: () => Promise.resolve(lossReview(ctx, preview, error)),
          status,
        });
  if (command.action === "reviewLoss") {
    const preview = await reviewLossForPage(
      id,
      command.bookingId,
      command.reservationId,
    );
    return showPanel(
      preview === "refused" || preview.revision !== command.revision
        ? "refused"
        : preview,
    );
  }
  const outcome = await markLost(
    id,
    command.bookingId,
    command.reservationId,
    command.revision,
    command.previewToken,
  );
  if (outcome === "warehouse_disabled") {
    return plainResponse(t("stock.hold.error.warehouse_disabled"), 409);
  }
  if (outcome === "loss_preview_changed") {
    const fresh = await reviewLossForPage(
      id,
      command.bookingId,
      command.reservationId,
    );
    return showPanel(fresh, 409, t("stock.loss.changed"));
  }
  if (outcome === "refused") return reject(409, t("stock.custody.conflict"));
  const confirmation = t("stock.loss.saved", { name: outcome.name });
  const warning = outcome.warnings[0];
  const message = warning
    ? `${confirmation} ${lossWarningMessage(warning)}`
    : confirmation;
  return showSavedChange(
    command.bookingId,
    ctx.path,
    ctx.back,
    outcome.root,
    message,
    warning ? "warning" : undefined,
  );
};

export const handleReservation = attendeeFormPost(
  "attendeeStock",
  async (id, session, form) => {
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
    if (command.action === "reviewLoss" || command.action === "mark_lost") {
      return handleLoss(session, id, command, { back, path, view }, reject);
    }
    const outcome = await save(id, command, path, back);
    if (outcome === "warehouse_disabled")
      return plainResponse(t("stock.hold.error.warehouse_disabled"), 409);
    if (outcome === "refused")
      return reject(
        409,
        "itemRevision" in command || command.action === "bulk_handover"
          ? t("stock.custody.conflict")
          : undefined,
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
