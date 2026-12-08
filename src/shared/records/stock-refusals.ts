/** The answers of the stock records for a command that writes nothing. */

import type { TxScope } from "#db/client.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { DeleteVerdict } from "#shared/rest/record.ts";
import {
  type RefusalWords,
  removeRowOrRefuse,
  resultWrites,
} from "#shared/rest/record-command.ts";
import type { Result } from "#shared/result.ts";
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
    message: (error: Error): string => t(`${stem}.${error}`),
    notFound: NOT_FOUND,
    status: (error: Error): number => statuses[error],
  }) as const;

/** The declaration of one stock record. `kind` names its fields and its
 *  resource in the JSON API. The delete page shows a reason
 *  before a row can go. `machine` answers whether it can. */
export const stockRecordSpec = <
  const Kind extends keyof typeof STOCK_SYSTEM.fields,
  const Surface extends string,
  const NameLabel extends string,
  ListRow,
  Row extends { id: number },
  Input,
  Failure extends string,
>(
  kind: Kind,
  surface: Surface,
  activityName: string,
  nameLabel: NameLabel,
  getAll: () => Promise<ListRow[]>,
  load: (id: number) => Promise<Row | null>,
  words: RefusalWords<Failure> & {
    readonly message: (error: "not_retired") => string;
  },
  machine: { readonly deletable: (row: Row) => boolean },
  writes: {
    create: (input: Input, tx?: TxScope) => Promise<Result<Row, Failure>>;
    update: (
      id: number,
      input: Input,
      tx?: TxScope,
    ) => Promise<Result<Row, Failure>>;
  },
  destroy: (id: number) => Promise<Result<unknown, Failure>>,
) => ({
  activityName,
  api: ADMIN_API_RESOURCES[`stock-${kind}s`],
  deleteBlock: (row: Row): string | null =>
    machine.deletable(row) ? null : words.message("not_retired"),
  fields: STOCK_SYSTEM.fields[kind],
  getAll,
  load,
  nameLabel,
  surface,
  write: resultWrites<Row, Input, Failure, DeleteVerdict>({
    ...words,
    create: writes.create,
    remove: removeRowOrRefuse({
      ...words,
      destroy: (row: Row) => destroy(row.id),
    }),
    transaction: "shared",
    update: writes.update,
  }),
});
