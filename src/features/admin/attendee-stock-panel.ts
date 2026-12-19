/** Attendee Stock tab panel loader shared by GET renders and POST refusal
 *  re-renders. Kept separate from `attendee-stock.ts` so `attendee-page.ts`
 *  never forms a cycle with the POST handler. */

import { settingsRead } from "#db/settings/read.ts";
import { loadAttendeeStockTabData } from "#db/stock/allocations/attendee-reads.ts";
import type { StockPicker } from "#db/stock/allocations/picker.ts";
import { loadBookingStock } from "#db/stock/booking-stock.ts";
import { Fragment } from "#jsx/jsx-runtime.ts";
import type { LoadedAttendee } from "#routes/admin/attendee-page-data.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import * as bookingStockPanel from "#templates/admin/attendee-stock.tsx";
import type { AllocateFormRetry } from "#templates/admin/stock/allocate-form.tsx";
import * as allocationPanel from "#templates/admin/stock/allocations.tsx";

/** Load and render the Stock tab panel for one attendee with fresh replay keys. */
export const renderAttendeeStockPanel = async (
  attendeeId: number,
  filter: StockPicker,
  retry?: AllocateFormRetry,
): Promise<JSX.Element> => {
  const loaded = await loadAttendeeStockTabData(attendeeId, filter);
  const idempotencyKeys = new Map(
    loaded.lines.map((line) => [line.listingAttendeeId, crypto.randomUUID()]),
  );
  return allocationPanel.AttendeeStockPanel({
    ...loaded,
    attendeeId,
    filter,
    idempotencyKeys,
    logisticsEnabled: settingsRead.features.logistics,
    retry,
  });
};

/** Build the Stock tab panel for GET `/admin/attendees/:id/stock`. */
export const loadAttendeeStockPanel = async (
  entity: LoadedAttendee,
  { query }: { query: URLSearchParams },
): Promise<JSX.Element> => {
  const sku = query.get("sku")?.trim() ?? "";
  const after = sku ? 0 : (parsePositiveInt(query.get("after") ?? "") ?? 0);
  const [allocations, bookings] = await Promise.all([
    renderAttendeeStockPanel(entity.attendee.id, { after, sku }),
    loadBookingStock(entity),
  ]);
  return Fragment({
    children: [bookingStockPanel.AttendeeStockPanel({ bookings }), allocations],
  });
};
