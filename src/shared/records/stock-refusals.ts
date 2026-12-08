/** The answers of the stock records for a command that writes nothing. */

import { t } from "#i18n";
import { sharedResultWrites } from "#shared/rest/record-command.ts";

/** The reason of a command for a row that is gone. */
const NOT_FOUND = "notFound";

/** The answer of each reason that a command of one stock record writes
 *  nothing, at the pages and at the JSON API. `stem` is the catalog key
 *  before the reason. `statuses` gives each reason its HTTP status. */
export const stockRefusals = <Error extends string>(
  stem: string,
  statuses: Readonly<Record<Error | typeof NOT_FOUND, number>>,
) => {
  const words = {
    message: (error: Error | typeof NOT_FOUND): string => t(`${stem}.${error}`),
    notFound: NOT_FOUND,
    status: (error: Error | typeof NOT_FOUND): number => statuses[error],
  } as const;
  return {
    ...words,
    writes: sharedResultWrites(words),
  } as const;
};
