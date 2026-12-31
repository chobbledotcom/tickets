/** The status button of a stock record page. The pages of a location and of
 *  an item share it. */

import {
  defineAdminRoutes,
  type RouteTable,
  recordRoutes,
} from "#features/admin/route-tables.ts";
import {
  createIdEntityHandler,
  type EntityLoader,
} from "#features/http/entity.ts";
import { adminRedirect } from "#features/http/response.ts";
import { guardedDestinationRoute } from "#features/http/route-gates.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface/index.ts";
import type { FormParams } from "#shared/forms/data.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { refuse } from "#shared/result.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";

/* jscpd:ignore-start -- static data, not code */
/** The page and the catalog name of each stock record, by its area. */
const NAMES = {
  stockItems: { kind: "item", page: "stockItem" },
  stockLocations: { kind: "location", page: "stockLocation" },
} as const;
/* jscpd:ignore-end */

type StockArea = keyof typeof NAMES;

/** Bind a guarded stock record POST route that loads the row by id. */
export const stockFormPost = <Row extends { readonly id: number }>(
  destination:
    | "stockItemAttributes"
    | "stockItemStatus"
    | "stockLocationAttributes"
    | "stockLocationStatus",
  load: EntityLoader<Row>,
  handle: (row: Row, form: FormParams) => Promise<Response>,
): RouteTable =>
  guardedDestinationRoute(destination, {
    post: ({ formGuard }) =>
      createIdEntityHandler(load)(formGuard)((row, _session, form) =>
        handle(row, form),
      ),
  });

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
    ...stockFormPost(
      `${page}Status`,
      spec.record.load,
      async (row: Row, form: FormParams) => {
        const command = spec.status.machine.readForm(form);
        const moved = command.success
          ? await spec.status.move(row.id, command.output)
          : refuse("refused");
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
  });
};
