/** Mark-lost confirmation preview and drift-checked commit handlers. */

import {
  getStockAllocationItemId,
  loadStockAllocationMarkLostPreview,
} from "#db/stock/allocation-reads.ts";
import { transitionStockAllocations } from "#db/stock/allocation-transitions.ts";
import { t } from "#i18n";
import {
  formReturnPath,
  returnPathFromQuery,
} from "#routes/admin/login-return.ts";
import { createIdEntityHandler, orNotFound } from "#routes/entity.ts";
import { errorRedirect, htmlResponse } from "#routes/response.ts";
import { formGuardAt, idPageGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { formatAllocateError } from "#shared/records/stock-allocations.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { formRevisionOrNull } from "#shared/stock/revision.ts";
import { stockAllocationMarkLostPage } from "#templates/admin/stock/allocation-actions.tsx";
import type { AdminSession } from "#types";
import { allocationTransitionSuccessRedirect } from "./stock-link-actions.ts";

const renderMarkLostPreview = (
  id: number,
  session: AdminSession,
  resolveReturnTo: (stockItemId: number) => string,
  error?: string,
  status = 200,
): Promise<Response> =>
  orNotFound(
    loadStockAllocationMarkLostPreview(id, requireRequestPrivateKey),
    (preview) => {
      const returnTo = resolveReturnTo(preview.allocation.stockItemId);
      return preview.kind === "not_checked_out"
        ? errorRedirect(
            returnTo,
            t("stock.allocation.mark_lost_not_checked_out"),
          )
        : htmlResponse(
            stockAllocationMarkLostPage(preview, session, returnTo, error),
            status,
          );
    },
  );

/** Render the before/after impact confirmation page before marking stock lost. */
export const handleAllocationMarkLostGet = idPageGuardAt(
  "stockAllocationMarkLost",
)((id, session, request) =>
  renderMarkLostPreview(
    id,
    session,
    (stockItemId) =>
      returnPathFromQuery(request) ??
      adminPath("stockItem", { id: stockItemId }),
  ),
);

/** Commit `mark_lost` only when the reviewed impact preview still matches live stock. */
export const handleAllocationMarkLostPost = createIdEntityHandler(
  getStockAllocationItemId,
)(formGuardAt("stockAllocationMarkLost"))(async (row, session, form) => {
  const returnTo = formReturnPath(
    form,
    "returnUrl",
    adminPath("stockItem", { id: row.stockItemId }),
  );
  const revision = formRevisionOrNull(form);
  const expectedPreviewToken = form.getString("previewToken");
  if (revision === null || expectedPreviewToken === "") {
    return errorRedirect(returnTo, t("stock.allocation.error.invalid_request"));
  }
  const moved = await transitionStockAllocations({
    event: "mark_lost",
    expectedPreviewToken,
    targets: [{ id: row.id, revision }],
  });
  if (!moved.ok) {
    if (moved.error.code === "loss_preview_changed") {
      return renderMarkLostPreview(
        row.id,
        session,
        () => returnTo,
        t("stock.allocation.error.loss_preview_changed"),
        409,
      );
    }
    return errorRedirect(returnTo, formatAllocateError(moved.error));
  }
  return allocationTransitionSuccessRedirect(
    "mark_lost",
    moved.value,
    returnTo,
  );
});
