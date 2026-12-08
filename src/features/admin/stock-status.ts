/** The status button of a stock record page. The pages of a location and of
 *  an item share it. */

import { t } from "#i18n";
import {
  destinationRoutes,
  type RouteTable,
  recordRoutes,
} from "#routes/admin/route-tables.ts";
import { createIdEntityHandler, type EntityLoader } from "#routes/entity.ts";
import { adminRedirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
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

/** The routes of one stock record, with the route of its status button.
 *  The button moves the row to the status that it names. A form with no
 *  valid command is a refusal. */
export const stockRecordRoutes = <
  Row extends { readonly id: number },
  Command,
  Failure extends string,
>(
  record: {
    readonly load: EntityLoader<Row>;
    readonly surface: keyof typeof NAMES;
  },
  pages: RouteTable,
  tabs: Parameters<typeof recordRoutes>[2],
  move: StatusMove<Command, unknown, Failure>,
  readForm: (
    form: FormParams,
  ) =>
    | { readonly output: Command; readonly success: true }
    | { readonly success: false },
  refusals: RefusalWords<NoInfer<Failure> | "refused">,
) => {
  const { kind, page } = NAMES[record.surface];
  const status = createIdEntityHandler(record.load)(
    formGuardAt(`${page}Status`),
  )(async (row, _session, form) => {
    const command = readForm(form);
    const moved = command.success
      ? await move(row.id, command.output)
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
      refusalVerdict(refusals, moved.error),
      adminPath(page, { id: row.id }),
    );
  });
  return {
    ...recordRoutes(record, pages, tabs),
    ...destinationRoutes({ [`${page}Status`]: { post: status } }),
  };
};
