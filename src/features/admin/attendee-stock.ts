/**
 * Attendee Stock tab loader and HTML allocation POST handler
 * (`POST /admin/attendees/:attendeeId/stock/allocate`).
 */

import { readRows } from "#db/read.ts";
import { and, equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { loadAttendeeStockTabData } from "#db/stock/allocation-reads.ts";
import { allocateStockToBooking } from "#db/stock/allocations.ts";
import { t } from "#i18n";
import type { LoadedAttendee } from "#routes/admin/attendee-page-data.ts";
import { warehouseFormGuardAt } from "#routes/admin/stock-link-actions.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import type { RouteParams } from "#routes/router.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { formatAllocateError } from "#shared/records/stock-allocations.ts";
import { readAllocateStockForm } from "#shared/stock/allocation-wire.ts";
import { AttendeeStockPanel } from "#templates/admin/stock/allocations.tsx";

const ALLOCATE_FORM_ERRORS = {
  booking_missing: "stock.allocation.error.booking_missing",
  item_missing: "stock.allocation.error.item_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
  status_invalid: "stock.allocation.error.invalid_request",
} as const;

/** Build the Stock tab panel for one attendee (`/admin/attendees/:id/stock`). */
export const loadAttendeeStockPanel = async (
  entity: LoadedAttendee,
): Promise<JSX.Element> =>
  AttendeeStockPanel({
    attendeeId: entity.attendee.id,
    lines: await loadAttendeeStockTabData(entity.attendee.id),
    logisticsEnabled: settingsRead.features.logistics,
  });

/** Allocate one stock item (and optional kit) to one of this attendee's
 *  booking lines. Verifies the booking line belongs to `:attendeeId`. */
export const handleAttendeeStockAllocate = (
  request: Request,
  params: RouteParams,
): Promise<Response> =>
  warehouseFormGuardAt("attendeeStockAllocate")(
    request,
    async (_session, form) => {
      const attendeeId = params.attendeeId as number;
      const attendee = await readRows(
        from(tables.attendees).where({ id: attendeeId }).probe(),
      );
      if (attendee.length === 0) return notFoundResponse();
      const returnPath = adminPath("attendeeStock", { attendeeId });
      const parsed = readAllocateStockForm(form);
      if (!parsed.ok) {
        return redirect(
          returnPath,
          t(ALLOCATE_FORM_ERRORS[parsed.error]),
          false,
        );
      }
      const owned = await readRows(
        from(tables.listing_attendees)
          .where((line) =>
            and(
              equal(line.id, parsed.value.listingAttendeeId),
              equal(line.attendeeId, attendeeId),
            ),
          )
          .probe(),
      );
      if (owned.length === 0) {
        return redirect(
          returnPath,
          t("stock.allocation.error.booking_missing"),
          false,
        );
      }
      const created = await allocateStockToBooking(parsed.value);
      if (!created.ok) {
        return redirect(returnPath, formatAllocateError(created.error), false);
      }
      const successKey =
        parsed.value.status === "checked_out"
          ? "stock.allocation.success.checked_out"
          : "stock.allocation.success.reserved";
      return redirect(returnPath, t(successKey), true);
    },
  );
