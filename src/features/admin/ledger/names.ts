import {
  ACCOUNT_TABLES,
  isRowAccountType,
  type RowAccountType,
} from "#accounting/accounts.ts";
import {
  combinePageParts,
  type PagePart,
  readPart,
} from "#db/fill-together.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { unique } from "#fp";
import { attendeeAndListingParts } from "#routes/admin/actions.ts";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";
import {
  type LedgerNames,
  ledgerNameOrNull,
} from "#templates/admin/ledger.tsx";

export const hasLedgerName = (
  type: RowAccountType,
  id: string,
  names: LedgerNames,
): boolean => ledgerNameOrNull(type, Number(id), names) !== null;

type LedgerSource = {
  account?: AccountRef;
  transfers?: readonly Transfer[];
  known?: Partial<LedgerNames>;
};

/** A statement needs its own account even when it has no transfers. */
function* accountsOf({ account, transfers = [] }: LedgerSource) {
  if (account) yield account;
  for (const { source, destination } of transfers) {
    yield source;
    yield destination;
  }
}

const missingIds = (
  accounts: AccountRef[] = [],
  known?: Map<number, string>,
) => {
  const ids = unique(accounts.map(({ id }) => Number(id)));
  return known ? ids.filter((id) => !known.has(id)) : ids;
};

const completeNames = (
  known: Map<number, string> | undefined,
  found: Map<number, string>,
) => {
  if (!known) return found;
  return found.size ? new Map([...known, ...found]) : known;
};

/** Past transfers can name records outside the current order. */
export const ledgerNamesPart = (
  source: LedgerSource,
): PagePart<LedgerNames> => {
  const { known = {} } = source;
  const rows = Object.groupBy(accountsOf(source), ({ type }) =>
    isRowAccountType(type) ? ACCOUNT_TABLES[type] : "singleton",
  );
  const parts = {
    ...attendeeAndListingParts(
      missingIds(rows.attendees, known.attendees?.names),
      missingIds(rows.listings, known.listings),
    ),
    modifiers: namesByIdsPart(
      tables.modifiers,
      missingIds(rows.modifiers, known.modifiers),
    ),
  };
  return combinePageParts(parts, ({ attendees, listings, modifiers }) => ({
    attendees: {
      kinds: completeNames(known.attendees?.kinds, attendees.kinds),
      names: completeNames(known.attendees?.names, attendees.names),
    },
    listings: completeNames(known.listings, listings),
    modifiers: completeNames(known.modifiers, modifiers),
  }));
};

export const loadLedgerNames = (source: LedgerSource) =>
  readPart(ledgerNamesPart(source));
