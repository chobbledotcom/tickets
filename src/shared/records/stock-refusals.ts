/** The answers and shared declaration of the stock records. */

import { t } from "#i18n";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type {
  AdminRecord,
  RecordAnswers,
  RecordApiDeclaration,
  RecordShapeOf,
} from "#shared/rest/record.ts";
import {
  type SharedResultWritePair,
  sharedResultWrites,
} from "#shared/rest/record-command.ts";
import type { Result } from "#shared/result.ts";
import { STOCK_LOCATION_FAILURE_STATUS } from "#shared/stock/commands.ts";
import { STOCK_ITEM_FAILURE_STATUS } from "#shared/stock/items.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  STOCK_LOCATION_ACTIVITY_NAME,
} from "#shared/stock/primitives.ts";
import type { StatusState } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** The reason of a command for a row that is gone. */
const NOT_FOUND = "notFound";

/** The answer of each reason that a command of one stock record writes
 *  nothing, at the pages and at the JSON API. `stem` is the catalog key
 *  before the reason. `statuses` gives each reason its HTTP status. */
export const stockRefusals = <Error extends string>(
  stem: string,
  statuses: Readonly<Record<Error, number>>,
) =>
  ({
    message: (error: Error): string =>
      t(`${stem}.${error === NOT_FOUND ? "not_found" : error}`),
    notFound: NOT_FOUND,
    status: (error: Error): number => statuses[error],
  }) as const;

/* jscpd:ignore-start -- static stock record metadata */
const STOCK_RECORD_META = {
  item: {
    activityName: STOCK_ITEM_ACTIVITY_NAME,
    nameLabel: "stock.item.delete.confirm_label",
    statuses: STOCK_ITEM_FAILURE_STATUS,
    surface: "stockItems",
  },
  location: {
    activityName: STOCK_LOCATION_ACTIVITY_NAME,
    nameLabel: "common.name",
    statuses: STOCK_LOCATION_FAILURE_STATUS,
    surface: "stockLocations",
  },
} as const;
/* jscpd:ignore-end */

type StockKind = keyof typeof STOCK_RECORD_META;
type FailureOfKind<Kind extends StockKind> =
  keyof (typeof STOCK_RECORD_META)[Kind]["statuses"] & string;
type StatusOfKind<Kind extends StockKind> =
  (typeof STOCK_SYSTEM.machines)[Kind]["start"];

type StockNamedRecord<
  Kind extends StockKind,
  Row extends { id: number; name: string },
  Input extends { name: string },
  ListRow,
> = Omit<
  AdminRecord<
    RecordShapeOf<Row, Input, Row, never, ListRow>,
    RecordAnswers<Row>,
    keyof Row & string,
    (typeof STOCK_RECORD_META)[Kind]["surface"]
  >,
  "api"
> &
  RecordApiDeclaration<(typeof ADMIN_API_RESOURCES)[`stock-${Kind}s`]>;

/** Define one named stock record (`item` or `location`), its refusal words,
 *  and its status command. The explicit return type keeps the API boundary flat. */
export const defineStockEntity = <
  const Kind extends StockKind,
  ListRow,
  Row extends { id: number; name: string } & StatusState<StatusOfKind<Kind>>,
  Input extends { name: string },
  Move,
>(
  kind: Kind,
  spec: {
    readonly destroy: (
      id: number,
    ) => Promise<Result<unknown, FailureOfKind<Kind>>>;
    readonly getAll: () => Promise<ListRow[]>;
    readonly load: (id: number) => Promise<Row | null>;
    readonly transition: Move;
    readonly writes: SharedResultWritePair<Row, Input, FailureOfKind<Kind>>;
  },
): {
  readonly record: StockNamedRecord<Kind, Row, Input, ListRow>;
  readonly refusals: ReturnType<typeof stockRefusals<FailureOfKind<Kind>>>;
  readonly status: {
    readonly machine: (typeof STOCK_SYSTEM.machines)[Kind];
    readonly move: Move;
    readonly refusals: ReturnType<typeof stockRefusals<FailureOfKind<Kind>>>;
  };
} => {
  type Failure = FailureOfKind<Kind>;
  type Shape = RecordShapeOf<Row, Input, Row, never, ListRow>;
  const meta = STOCK_RECORD_META[kind];
  const refusals = stockRefusals<Failure | "notFound">(
    `stock.${kind}.error`,
    meta.statuses as Readonly<Record<Failure | "notFound", number>>,
  );
  const surface: (typeof STOCK_RECORD_META)[Kind]["surface"] = meta.surface;
  const deletableStatuses: readonly string[] =
    STOCK_SYSTEM.machines[kind].deletableStatuses;
  const record = defineNamedRowRecord<Shape>()({
    activityName: meta.activityName,
    api: ADMIN_API_RESOURCES[`stock-${kind}s`] as AdminApiResource,
    deleteBlock: (row: Row): string | null =>
      deletableStatuses.includes(row.status)
        ? null
        : refusals.message("not_retired" as Failure),
    fields: STOCK_SYSTEM.fields[kind],
    getAll: spec.getAll,
    load: spec.load,
    nameLabel: meta.nameLabel,
    surface,
    write: sharedResultWrites<Failure | "notFound">(refusals)(
      spec.writes,
      spec.destroy,
    ),
  }) as StockNamedRecord<Kind, Row, Input, ListRow>;
  return {
    record,
    refusals,
    status: {
      machine: STOCK_SYSTEM.machines[kind],
      move: spec.transition,
      refusals,
    },
  };
};
