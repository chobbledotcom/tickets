/**
 * Attendee Stock tab loader and HTML allocation POST handler
 * (`POST /admin/attendees/:attendeeId/stock/allocate`).
 */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { queryOnePrimary } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { allocateStockToBooking } from "#db/stock/allocations.ts";
import { loadAttendeeStockTabData } from "#db/stock/attendee-stock-reads.ts";
import { t } from "#i18n";
import type { LoadedAttendee } from "#routes/admin/attendee-page-data.ts";
import { createEntityHandler } from "#routes/entity.ts";
import { errorRedirect, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { formatAllocateError } from "#shared/records/stock-allocations.ts";
import { readAllocateStockForm } from "#shared/stock/allocation-wire.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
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
  const after = sku ? 0 : (parsePositiveInt(query.get("after") ?? "") ?? 0);
  const filter = { after, sku };
  return AttendeeStockPanel({
    ...(await loadAttendeeStockTabData(entity.attendee.id, filter)),
    attendeeId: entity.attendee.id,
    filter,
    logisticsEnabled: settingsRead.features.logistics,
  });
};

const loadExistingAttendeeId = async ({
  attendeeId,
}: {
  readonly attendeeId: number;
}): Promise<number | null> => {
  const found = await queryOnePrimary(
    from(tables.attendees)
      .where({ id: attendeeId, kind: ATTENDEE_KIND })
      .probe(),
  );
  return found === null ? null : attendeeId;
};

/** Allocate one stock item (and optional kit) to one of this attendee's
 *  booking lines. Verifies the booking line belongs to `:attendeeId`. */
export const handleAttendeeStockAllocate = createEntityHandler<
  { readonly attendeeId: number },
  number
>(loadExistingAttendeeId)(formGuardAt("attendeeStockAllocate"))(
  async (attendeeId, _session, form) => {
    const returnPath = adminPath("attendeeStock", { attendeeId });
    const parsed = readAllocateStockForm(form);
    if (!parsed.ok) {
      return errorRedirect(returnPath, t(ALLOCATE_FORM_ERRORS[parsed.error]));
    }
    const created = await allocateStockToBooking({
      ...parsed.value,
      attendeeId,
    });
    if (!created.ok) {
      return errorRedirect(returnPath, formatAllocateError(created.error));
    }
    const successKey =
      parsed.value.status === "checked_out"
        ? "stock.allocation.success.checked_out"
        : "stock.allocation.success.reserved";
    return redirect(returnPath, t(successKey), true);
  },
);
