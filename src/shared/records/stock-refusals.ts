/** The answers of the stock records for a command that writes nothing. */

import type { TxScope } from "#db/client.ts";
import { t } from "#i18n";
import type { DeleteVerdict } from "#shared/rest/record.ts";
import {
  type RefusalWords,
  removeRowOrRefuse,
  resultWrites,
} from "#shared/rest/record-command.ts";
import type { Result } from "#shared/result.ts";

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

/** The save and delete adapter shared by stock records. */
export const stockResultWrites = <
  Row extends { id: number },
  Input,
  Failure extends string,
>(
  words: RefusalWords<Failure>,
  writes: {
    create: (input: Input, tx?: TxScope) => Promise<Result<Row, Failure>>;
    update: (
      id: number,
      input: Input,
      tx?: TxScope,
    ) => Promise<Result<Row, Failure>>;
  },
  destroy: (id: number) => Promise<Result<unknown, Failure>>,
) =>
  resultWrites<Row, Input, Failure, DeleteVerdict>({
    ...words,
    create: writes.create,
    remove: removeRowOrRefuse({
      ...words,
      destroy: (row: Row) => destroy(row.id),
    }),
    transaction: "shared",
    update: writes.update,
  });
