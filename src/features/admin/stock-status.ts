/** The status button of a stock record page. The pages of a location and of
 *  an item share it. */

import { t } from "#i18n";
import {
  defineAdminRoutes,
  type RouteTable,
  recordRoutes,
} from "#routes/admin/route-tables.ts";
import { createIdEntityHandler, type EntityLoader } from "#routes/entity.ts";
import { adminRedirect } from "#routes/response.ts";
import { guardedDestinationRoute } from "#routes/route-gates.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { errorResult } from "#shared/result.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";

/* jscpd:ignore-start -- static data, not code */
/** The page and the catalog name of each stock record, by its area. */
const NAMES = {
  stockItems: { kind: "item", page: "stockItem" },
  stockLocations: { kind: "location", page: "stockLocation" },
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
  const { kind, page } = NAMES[spec.record.surface];
  return defineAdminRoutes({
    ...recordRoutes(spec.record, spec.pages, spec.tabs),
    ...guardedDestinationRoute(`${page}Status`, {
      post: ({ formGuard }) =>
        createIdEntityHandler(spec.record.load)(formGuard)(
          async (row, _session, form) => {
            const command = spec.status.machine.readForm(form);
            const moved = command.success
              ? await spec.status.move(row.id, command.output)
              : errorResult("refused" as const);
            if (moved.ok) {
              return adminRedirect(
                page,
                { id: row.id },
                t(`stock.${kind}.success.moved`),
                true,
              );
            }
            return pageFailureResponse(
              refusalVerdict(spec.status.refusals, moved.error),
              adminPath(page, { id: row.id }),
            );
          },
        ),
    }),
  });
};
