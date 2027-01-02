/** The answers and shared declaration of the stock records. */

import type { TxScope } from "#db/client.ts";
import type { PagePart } from "#db/fill-together.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import {
  type RefusalWords,
  refusalVerdict,
  sharedResultWrites,
} from "#shared/rest/record-command.ts";
import type { Result } from "#shared/result.ts";
import type { ImpactBlock } from "#shared/stock/catalogue-impact.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  STOCK_LOCATION_ACTIVITY_NAME,
} from "#shared/stock/primitives.ts";
import type { StatusState } from "#shared/stock/status-machine.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** The reason of a command for a row that is gone. */
const NOT_FOUND = "notFound";

export const stockLinkVerdict = <Failure extends string>(
  words: RefusalWords<Failure>,
  error: Failure | ImpactBlock,
) => {
  if (error === "has_reservation")
    return {
      kind: "refused" as const,
      message: t("stock.item.error.has_reservation"),
      status: 409,
    };
  return error === "count_overflow"
    ? { kind: "refused" as const, message: t("stock.impact.overflow") }
    : refusalVerdict(words, error);
};

/** The answer of each reason that a command of one stock record writes
 *  nothing, at the pages and at the JSON API. `stem` is the catalog key
 *  before the reason. `statuses` gives each reason its HTTP status. */
export const stockRefusals = <Error extends string>(
  stem: string,
  statuses: Readonly<Record<Error, number>>,
) =>
  ({
    message: (error: Error): string => t(`${stem}.${error}`),
    notFound: NOT_FOUND,
    status: (error: Error): number => statuses[error],
  }) as const;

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
} as const;
/* jscpd:ignore-end */

type StockKind = keyof typeof STOCK_RECORD_META;
type StatusOfKind<Kind extends StockKind> =
  (typeof STOCK_SYSTEM.machines)[Kind]["start"];

/** The declaration of one stock record. `kind` names its metadata, its
 *  fields, its machine, and its resource in the JSON API. The delete page
 *  shows a reason before a row can go. */
export const stockRecordSpec = <
  const Kind extends StockKind,
  ListRow,
  Row extends { id: number } & StatusState<StatusOfKind<Kind>>,
  Input,
  Failure extends string,
>(
  kind: Kind,
  allPart: () => PagePart<ListRow[]>,
  onePart: (id: number) => PagePart<Row | null>,
  words: RefusalWords<Failure> & {
    readonly message: (error: "not_retired") => string;
  },
  writes: {
    create: (input: Input, tx?: TxScope) => Promise<Result<Row, Failure>>;
    update: (
      id: number,
      input: Input,
      tx?: TxScope,
    ) => Promise<Result<Row, Failure>>;
  },
  destroy: (id: number) => Promise<Result<unknown, Failure>>,
) => {
  const meta = STOCK_RECORD_META[kind];
  const surface: (typeof STOCK_RECORD_META)[Kind]["surface"] = meta.surface;
  const deletableStatuses: readonly string[] =
    STOCK_SYSTEM.machines[kind].deletableStatuses;
  return {
    activityName: meta.activityName,
    allPart,
    api: ADMIN_API_RESOURCES[`stock-${kind}s`],
    deleteBlock: (row: Row): string | null =>
      deletableStatuses.includes(row.status)
        ? null
        : words.message("not_retired"),
    fields: STOCK_SYSTEM.fields[kind],
    nameLabel: meta.nameLabel,
    onePart,
    surface,
    write: sharedResultWrites<Failure>(words)(writes, destroy),
  };
};

/** The status command of one stock record. It holds the machine that reads
 *  the command, the write that runs it, and the answers of a refusal. */
export const stockStatus = <const Kind extends StockKind, Move, Words>(
  kind: Kind,
  move: Move,
  refusals: Words,
) => ({ machine: STOCK_SYSTEM.machines[kind], move, refusals });
