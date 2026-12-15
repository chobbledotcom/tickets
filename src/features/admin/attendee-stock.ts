/**
 * Attendee Stock tab loader and HTML allocation POST handler
 * (`POST /admin/attendees/:attendeeId/stock/allocate`).
 */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { queryOnePrimary } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { loadAttendeeStockTabData } from "#db/stock/allocation-reads.ts";
import { allocateStockToBooking } from "#db/stock/allocations.ts";
import { t } from "#i18n";
import type { LoadedAttendee } from "#routes/admin/attendee-page-data.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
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
  { query }: { query: URLSearchParams },
): Promise<JSX.Element> => {
  const sku = query.get("sku")?.trim() ?? "";
  const cursor = Number(query.get("after"));
  const after = !sku && Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0;
  const filter = { after, sku };
  return AttendeeStockPanel({
    ...(await loadAttendeeStockTabData(entity.attendee.id, filter)),
    attendeeId: entity.attendee.id,
    filter,
    logisticsEnabled: settingsRead.features.logistics,
  });
};

/** Allocate one stock item (and optional kit) to one of this attendee's
 *  booking lines. Verifies the booking line belongs to `:attendeeId`. */
export const handleAttendeeStockAllocate = (
  request: Request,
  params: RouteParams,
): Promise<Response> =>
  formGuardAt("attendeeStockAllocate")(request, async (_session, form) => {
    const attendeeId = params.attendeeId as number;
    const exists =
      (await queryOnePrimary(
        from(tables.attendees)
          .where({ id: attendeeId, kind: ATTENDEE_KIND })
          .probe(),
      )) !== null;
    if (!exists) return notFoundResponse();
    const returnPath = adminPath("attendeeStock", { attendeeId });
    const parsed = readAllocateStockForm(form);
    if (!parsed.ok) {
      return redirect(returnPath, t(ALLOCATE_FORM_ERRORS[parsed.error]), false);
    }
    const created = await allocateStockToBooking({
      ...parsed.value,
      attendeeId,
    });
    if (!created.ok) {
      return redirect(returnPath, formatAllocateError(created.error), false);
    }
    const successKey =
      parsed.value.status === "checked_out"
        ? "stock.allocation.success.checked_out"
        : "stock.allocation.success.reserved";
    return redirect(returnPath, t(successKey), true);
  });
