/** The answers and shared declaration of the stock records. */

import type { TxScope } from "#db/client.ts";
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
import { sharedResultWrites } from "#shared/rest/record-command.ts";
import type { Result } from "#shared/result.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  STOCK_LOCATION_ACTIVITY_NAME,
  STOCK_POOL_ACTIVITY_NAME,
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

/** Curried refusal builder bound to one stock catalog stem (`stock.<kind>.error`). */
export const stockRefusalsFor =
  (stem: string) =>
  <Error extends string>(statuses: Readonly<Record<Error, number>>) =>
    stockRefusals<Error>(stem, statuses);

/* jscpd:ignore-start -- static stock record metadata */
const STOCK_RECORD_META = {
  item: {
    activityName: STOCK_ITEM_ACTIVITY_NAME,
    nameLabel: "stock.item.delete.confirm_label",
    surface: "stockItems",
  },
  location: {
    activityName: STOCK_LOCATION_ACTIVITY_NAME,
    nameLabel: "common.name",
    surface: "stockLocations",
  },
  pool: {
    activityName: STOCK_POOL_ACTIVITY_NAME,
    nameLabel: "common.name",
    surface: "stockPools",
  },
} as const;
/* jscpd:ignore-end */

type StockRecordKind = keyof typeof STOCK_RECORD_META;
type StockKind = Exclude<StockRecordKind, "pool">;
type StatusOfKind<Kind extends StockKind> =
  (typeof STOCK_SYSTEM.machines)[Kind]["start"];

type StockRowOf<Kind extends StockRecordKind> = Kind extends StockKind
  ? { id: number; name: string } & StatusState<StatusOfKind<Kind>>
  : { id: number; name: string };

type StockStatusResult<
  Kind extends StockRecordKind,
  Move,
  Failure extends string,
> = Kind extends StockKind
  ? {
      readonly machine: (typeof STOCK_SYSTEM.machines)[Kind];
      readonly move: Move;
      readonly refusals: ReturnType<typeof stockRefusals<Failure>>;
    }
  : undefined;

type StockWriteOutcome<Row, Statuses> = Promise<
  Result<Row, keyof Statuses & string>
>;

type StockEntityResult<
  Kind extends StockRecordKind,
  Row extends { id: number; name: string },
  Input extends { name: string },
  ListRow,
  Move,
  Failure extends string,
> = {
  readonly record: Omit<
    AdminRecord<
      RecordShapeOf<Row, Input, Row, never, ListRow>,
      RecordAnswers<Row>,
      keyof Row & string,
      (typeof STOCK_RECORD_META)[Kind]["surface"]
    >,
    "api"
  > &
    RecordApiDeclaration<(typeof ADMIN_API_RESOURCES)[`stock-${Kind}s`]>;
  readonly refusals: ReturnType<typeof stockRefusals<Failure>>;
  readonly status: StockStatusResult<Kind, Move, Failure>;
};

/** Define one named stock record (`item`, `location`, or `pool`), its refusals,
 *  and (when `transition` is supplied) its status command. */
export const defineStockEntity =
  <
    const Kind extends StockRecordKind,
    Statuses extends Readonly<Record<"notFound", number>> &
      Readonly<Record<string, number>>,
  >(
    kind: Kind,
    statuses: Statuses,
  ) =>
  <
    ListRow,
    Row extends StockRowOf<Kind>,
    Input extends { name: string },
    Move = undefined,
  >(spec: {
    readonly destroy: (id: number) => StockWriteOutcome<unknown, Statuses>;
    readonly getAll: () => Promise<ListRow[]>;
    readonly load: (id: number) => Promise<Row | null>;
    readonly transition?: Move;
    readonly writes: {
      create: (input: Input, tx?: TxScope) => StockWriteOutcome<Row, Statuses>;
      update: (
        id: number,
        input: Input,
        tx?: TxScope,
      ) => StockWriteOutcome<Row, Statuses>;
    };
  }): StockEntityResult<
    Kind,
    Row,
    Input,
    ListRow,
    Move,
    (keyof Statuses & string) | "notFound"
  > => {
    type Failure = (keyof Statuses & string) | "notFound";
    type Shape = RecordShapeOf<Row, Input, Row, never, ListRow>;
    const { destroy, getAll, load, transition, writes } = spec;
    const stem = `stock.${kind}.error`;
    const refusals = stockRefusals<Failure>(
      stem,
      statuses as Readonly<Record<Failure, number>>,
    );
    const meta = STOCK_RECORD_META[kind];
    const surface: (typeof STOCK_RECORD_META)[Kind]["surface"] = meta.surface;
    const deleteBlock =
      kind === "pool"
        ? undefined
        : (row: Row): string | null => {
            const machine =
              kind === "item"
                ? STOCK_SYSTEM.machines.item
                : STOCK_SYSTEM.machines.location;
            const deletable: readonly string[] = machine.deletableStatuses;
            return deletable.includes((row as StatusState<string>).status)
              ? null
              : t(`${stem}.not_retired`);
          };
    const common = {
      activityName: meta.activityName,
      api: ADMIN_API_RESOURCES[`stock-${kind}s`] as AdminApiResource,
      fields: STOCK_SYSTEM.fields[kind],
      getAll,
      load,
      nameLabel: meta.nameLabel,
      surface,
      write: sharedResultWrites<Failure>(refusals)(writes, destroy),
    };
    const record = (
      deleteBlock === undefined
        ? defineNamedRowRecord<Shape>()(common)
        : defineNamedRowRecord<Shape>()({ ...common, deleteBlock })
    ) as StockEntityResult<Kind, Row, Input, ListRow, Move, Failure>["record"];
    const status = (
      kind === "pool"
        ? undefined
        : {
            machine: STOCK_SYSTEM.machines[kind as StockKind],
            move: transition as Move,
            refusals,
          }
    ) as StockStatusResult<Kind, Move, Failure>;
    return { record, refusals, status };
  };
