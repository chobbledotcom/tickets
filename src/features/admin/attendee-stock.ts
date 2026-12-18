/**
 * Attendee Stock tab HTML allocation POST handler
 * (`POST /admin/attendees/:attendeeId/stock/allocate`).
 *
 * Refusals re-render the Stock tab in place with fresh live facts and a new
 * replay key. Safe SKU, quantity, and kit choices stay filled for review.
 */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { queryOnePrimary } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { StockPicker } from "#db/stock/allocations/picker.ts";
import { commitReviewedStockAssignment } from "#db/stock/allocations/writes.ts";
import { t } from "#i18n";
import { attendeePage } from "#routes/admin/attendee-page.ts";
import { renderAttendeeStockPanel } from "#routes/admin/attendee-stock-panel.ts";
import { stockCommandRedirect } from "#routes/admin/stock/outcome.ts";
import type { AuthSession } from "#routes/auth.ts";
import { createEntityHandler } from "#routes/entity.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  formatAllocateError,
  stockAllocationRefusals,
} from "#shared/records/stock-allocations.ts";
import { readReviewedAssignForm } from "#shared/stock/allocations/wire.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

const ALLOCATE_FORM_ERRORS = {
  booking_missing: "stock.allocation.error.booking_missing",
  invalid_request: "stock.allocation.error.invalid_request",
  item_missing: "stock.allocation.error.item_missing",
  quantity_invalid: "stock.kit.quantity_invalid",
} as const;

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

const filterFromForm = (form: FormParams): StockPicker => {
  const sku = form.getString("filterSku").trim();
  const after = sku
    ? 0
    : (parsePositiveInt(form.getString("filterAfter")) ?? 0);
  return { after, sku };
};

const renderStockRefusal = (
  session: AuthSession,
  attendeeId: number,
  form: FormParams,
  error: string,
  status: number,
): Promise<Response> => {
  const filter = filterFromForm(form);
  const retry = {
    error,
    includeKit: form.getString("includeKit") === "1",
    listingAttendeeId: parsePositiveInt(form.getString("listingAttendeeId")),
    quantity: form.getString("quantity"),
    stockItemId: parsePositiveInt(form.getString("stockItemId")),
  };
  return attendeePage.renderPage(session, attendeeId, "stock", {
    panel: () => renderAttendeeStockPanel(attendeeId, filter, retry),
    status,
  });
};

/** Allocate one stock item (and optional kit) to one reviewed booking line. */
export const handleAttendeeStockAllocate = createEntityHandler<
  { readonly attendeeId: number },
  number
>(loadExistingAttendeeId)(formGuardAt("attendeeStockAllocate"))(
  async (attendeeId, session, form) => {
    const returnPath = adminPath("attendeeStock", { attendeeId });
    const parsed = readReviewedAssignForm(form, attendeeId);
    if (!parsed.ok) {
      return renderStockRefusal(
        session,
        attendeeId,
        form,
        t(ALLOCATE_FORM_ERRORS[parsed.error]),
        400,
      );
    }
    const saved = await commitReviewedStockAssignment(parsed.value);
    if (!saved.ok) {
      return renderStockRefusal(
        session,
        attendeeId,
        form,
        formatAllocateError(saved.error),
        stockAllocationRefusals.status(saved.error.code),
      );
    }
    return stockCommandRedirect(returnPath, {
      kind: parsed.value.kind,
      result: saved.value,
    });
  },
);
