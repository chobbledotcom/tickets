import * as v from "valibot";
import { settingsRead } from "#db/settings/read.ts";
import { changeReservation } from "#db/stock/reservation-command.ts";
import { t } from "#i18n";
import { attendeePage, stockPanel } from "#routes/admin/attendee-page.ts";
import { attendeeFormPost } from "#routes/admin/attendees-route-helpers.ts";
import { singleFields } from "#routes/admin/stock-form-input.ts";
import { notFoundResponse, plainResponse, redirect } from "#routes/response.ts";
import {
  type ReservationCommand,
  ReservationForm,
} from "#shared/stock/booking-availability.ts";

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
    const outcome = await changeReservation(id, command);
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
} satisfies Record<ReservationCommand["action"], string>;
