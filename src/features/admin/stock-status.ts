/** The status button of a stock record page. The pages of a location and of
 *  an item share it. */

import type * as v from "valibot";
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
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import { pageFailureResponse } from "#shared/rest/record-failure.ts";
import { errorResult } from "#shared/result.ts";
import type { StatusMove } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/* jscpd:ignore-start -- static data, not code */
/** The page and the catalog name of each stock record, by its area. */
const NAMES = {
  stockItems: { kind: "item", page: "stockItem" },
  stockLocations: { kind: "location", page: "stockLocation" },
} as const;
/* jscpd:ignore-end */

type StockArea = keyof typeof NAMES;
type StockKindOf<Area extends StockArea> = (typeof NAMES)[Area]["kind"];
type CommandOf<Area extends StockArea> = v.InferOutput<
  (typeof STOCK_SYSTEM.machines)[StockKindOf<Area>]["TransitionSchema"]
>;

/** The routes of one stock record, with the route of its status button.
 *  The button moves the row to the status that it names. A form with no
 *  valid command is a refusal. */
export const stockRecordRoutes = <
  Area extends StockArea,
  Row extends { readonly id: number },
  Failure extends string,
>(spec: {
  move: StatusMove<CommandOf<NoInfer<Area>>, unknown, Failure>;
  pages: RouteTable;
  record: {
    readonly load: EntityLoader<Row>;
    readonly surface: Area;
  };
  refusals: RefusalWords<NoInfer<Failure> | "refused">;
  tabs: Parameters<typeof recordRoutes>[2];
}) => {
  const { kind, page } = NAMES[spec.record.surface];
  const machine = STOCK_SYSTEM.machines[kind];
  const status = createIdEntityHandler(spec.record.load)(
    formGuardAt(`${page}Status`),
  )(async (row, _session, form) => {
    const command = machine.readForm(form);
    const moved = command.success
      ? await spec.move(row.id, command.output as CommandOf<Area>)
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
      refusalVerdict(spec.refusals, moved.error),
      adminPath(page, { id: row.id }),
    );
  });
  return {
    ...recordRoutes(spec.record, spec.pages, spec.tabs),
    ...destinationRoutes({ [`${page}Status`]: { post: status } }),
  };
};
