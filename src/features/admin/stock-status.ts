/** The status button of a stock record page. The pages of a location and of
 *  an item share it. */

import { tables } from "#db/select/tables.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { t } from "#i18n";
import { formReturnPath } from "#routes/admin/login-return.ts";
import {
  defineAdminRoutes,
  destinationRoutes,
  type RouteTable,
  recordRoutes,
} from "#routes/admin/route-tables.ts";
import { createIdEntityHandler, type EntityLoader } from "#routes/entity.ts";
import { redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { RefusalWords } from "#shared/rest/record-command.ts";
import { pageRefusalResponse } from "#shared/rest/record-failure.ts";
import { errorResult } from "#shared/result.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { probeEntityId } from "./stock-link-actions.ts";

/* jscpd:ignore-start -- static data, not code */
/** The page and the catalog name of each stock record, by its area. */
const NAMES = {
  stockItems: { kind: "item", page: "stockItem", table: "stock_items" },
  stockLocations: {
    kind: "location",
    page: "stockLocation",
    table: "stock_locations",
  },
} as const;
/* jscpd:ignore-end */

type StockArea = keyof typeof NAMES;

/** The routes of one stock record, with the route of its status button.
 *  The button moves the row to the status that it names. A form with no
 *  valid command is a refusal. The machine of `status` reads the form, so its
 *  `move` must take the command of that machine. */
export const stockRecordRoutes = <
  Row extends { readonly id: number },
  Command,
  Failure extends string,
>(spec: {
  pages: RouteTable;
  record: {
    readonly load: EntityLoader<Row>;
    readonly surface: StockArea;
  };
  status: {
    readonly machine: {
      readonly readForm: (
        form: FormParams,
      ) =>
        | { readonly output: Command; readonly success: true }
        | { readonly success: false };
    };
    readonly move: StatusMove<NoInfer<Command>, unknown, Failure>;
    readonly refusals: RefusalWords<NoInfer<Failure> | "refused">;
  };
  tabs: Parameters<typeof recordRoutes>[2];
}) => {
  const { kind, page, table } = NAMES[spec.record.surface];
  const press = createIdEntityHandler(
    probeEntityId(stockRowExistsPrimary(tables[table])),
  )(formGuardAt(`${page}Status`))(async (id, _session, form) => {
    const returnTo = formReturnPath(form, "returnTo", adminPath(page, { id }));
    const command = spec.status.machine.readForm(form);
    const moved = command.success
      ? await spec.status.move(id, command.output)
      : errorResult("refused" as const);
    if (moved.ok) {
      return redirect(returnTo, t(`stock.${kind}.success.moved`), true);
    }
    return pageRefusalResponse(spec.status.refusals, moved.error, returnTo);
  });
  return defineAdminRoutes({
    ...recordRoutes(spec.record, spec.pages, spec.tabs),
    ...destinationRoutes({ [`${page}Status`]: { post: press } }),
  });
};
