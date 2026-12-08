/**
 * Admin stock location routes: the record pages, and the button that moves a
 * location to another status. Both doors read the one stock location record.
 */

import {
  type StockLocation,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { t } from "#i18n";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import { adminRedirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { adminPath } from "#shared/admin-surface.ts";
import {
  stockLocationRecord,
  stockLocationRefusals,
} from "#shared/records/stock-locations.ts";
import { formFieldsInput, shownFieldKeys } from "#shared/rest/field-reads.ts";
import { refusalVerdict } from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { errorResult } from "#shared/result.ts";
import {
  formRevisionOrNull,
  readStockLocationTransitionForm,
} from "#shared/stock/commands.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { pageRenders } from "#templates/admin/resource-pages.tsx";
import {
  getStockLocationForm,
  getStockLocationPages,
  StockLocationEditPanel,
  stockLocationDeletePage,
} from "#templates/admin/stock/locations.tsx";
import { recordPanelPage } from "./record-edit-page.ts";

const stockLocationPage: EditEntityPage<StockLocation> = recordPanelPage(
  stockLocationRecord,
  (location, submitted) => StockLocationEditPanel({ location, ...submitted }),
);

const FIELDS = STOCK_SYSTEM.fields.location;

/** The form shows a box for each field. */
const shownFields = (): ReadonlySet<string> =>
  shownFieldKeys(FIELDS, getStockLocationForm().fields, []);

const pages = recordPages(stockLocationRecord, {
  form: getStockLocationForm(),
  renderDelete: stockLocationDeletePage,
  renderEditError: stockLocationPage.renderEditError,
  ...pageRenders(getStockLocationPages),
  // The edit page sends the revision that it read. A create sends none.
  toInput: (values, form) => ({
    ...formFieldsInput(FIELDS, values, shownFields()),
    expectedRevision: formRevisionOrNull(form),
  }),
});

/** Move one location to the status that the pressed button names. */
const handleStatusPost: TypedRouteHandler<"POST /admin/stock/locations/:id/status"> =
  createIdEntityHandler(stockLocationRecord.load)(
    formGuardAt("stockLocationStatus"),
  )(async (location, _session, form) => {
    const command = readStockLocationTransitionForm(form);
    const moved = command.success
      ? await transitionStockLocation(location.id, command.output)
      : errorResult("refused" as const);
    if (moved.ok) {
      return adminRedirect(
        "stockLocation",
        { id: location.id },
        t("stock.location.success.moved"),
        true,
      );
    }
    return pageFailureResponse(
      refusalVerdict(stockLocationRefusals, moved.error),
      adminPath("stockLocation", { id: location.id }),
    );
  });

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(stockLocationRecord, pages, stockLocationPage),
  "POST /admin/stock/locations/:id/status": handleStatusPost,
});
