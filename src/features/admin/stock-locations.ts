/**
 * Admin stock location routes: the record pages, and the button that moves a
 * location to another status. Both doors read the one stock location record.
 */

import * as v from "valibot";
import {
  type StockLocation,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { t } from "#i18n";
import type { EditEntityPage } from "#routes/admin/entity-write-tab.ts";
import { defineAdminRoutes, recordRoutes } from "#routes/admin/route-tables.ts";
import { createIdEntityHandler } from "#routes/entity.ts";
import {
  adminRedirect,
  errorRedirect,
  notFoundResponse,
} from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { StockLocationTransitionBodySchema } from "#shared/admin-api-stock.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import { formFieldsInput, shownFieldKeys } from "#shared/rest/field-reads.ts";
import { recordPages } from "#shared/rest/record-pages.ts";
import { errorResult } from "#shared/result.ts";
import { stockLocationDeletable } from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { parseSignedInt } from "#shared/validation/number.ts";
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
  { deleteVisible: stockLocationDeletable },
);

const FIELDS = STOCK_SYSTEM.fields.location;

/** The form shows a box for each field. */
const shownFields = (): ReadonlySet<string> =>
  shownFieldKeys(FIELDS, getStockLocationForm().fields, []);

const pages = recordPages(stockLocationRecord, {
  deleteGuard: (location) =>
    Promise.resolve(
      stockLocationDeletable(location)
        ? null
        : t("stock.location.error.not_retired"),
    ),
  form: getStockLocationForm(),
  renderDelete: stockLocationDeletePage,
  renderEditError: stockLocationPage.renderEditError,
  ...pageRenders(getStockLocationPages),
  // The edit page sends the revision that it read. A create sends none.
  toInput: (values, form) => ({
    ...formFieldsInput(FIELDS, values, shownFields()),
    expectedRevision: parseSignedInt(form.getString("revision")),
  }),
});

/** Move one location to the status that the pressed button names. */
const handleStatusPost: TypedRouteHandler<"POST /admin/stock/locations/:id/status"> =
  createIdEntityHandler(stockLocationRecord.load)(
    formGuardAt("stockLocationStatus"),
  )(async (location, _session, form) => {
    const command = v.safeParse(StockLocationTransitionBodySchema, {
      event: form.getString("event"),
      revision: parseSignedInt(form.getString("revision")),
    });
    const moved = command.success
      ? await transitionStockLocation(
          location.id,
          command.output.event,
          command.output.revision,
        )
      : errorResult("refused" as const);
    if (!moved.ok && moved.error === "not-found") return notFoundResponse();
    return moved.ok
      ? adminRedirect(
          "stockLocation",
          { id: location.id },
          t("stock.location.success.moved"),
          true,
        )
      : errorRedirect(
          adminPath("stockLocation", { id: location.id }),
          t(`stock.location.error.${moved.error}`),
        );
  });

export const adminHandlers = defineAdminRoutes({
  ...recordRoutes(stockLocationRecord, pages, stockLocationPage),
  "POST /admin/stock/locations/:id/status": handleStatusPost,
});
