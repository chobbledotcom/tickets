import {
  ATTENDEE,
  BUSINESS_COST,
  COST,
  MODIFIER,
  REVENUE,
  type RowAccountType,
} from "#accounting/accounts.ts";
import { readPage } from "#db/fill-together.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { isOneOf, keepAndTake, unique } from "#fp";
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

const missingIds = (
  accounts: AccountRef[],
  known: Map<number, string> | undefined,
  ...types: RowAccountType[]
) => {
  const matches = isOneOf(types);
  const ids = keepAndTake(
    (account: AccountRef) => matches(account.type),
    (account) => Number(account.id),
  )(accounts);
  const distinct = unique(ids);
  return known ? distinct.filter((id) => !known.has(id)) : distinct;
};

const completeNames = (
  known: Map<number, string> | undefined,
  found: Map<number, string>,
) => {
  if (!known) return found;
  return found.size ? new Map([...known, ...found]) : known;
};

export const accountsOf = (transfers: Transfer[]): AccountRef[] =>
  transfers.flatMap((transfer) => [transfer.source, transfer.destination]);

/** Past transfers can name records outside the current order. */
export const loadLedgerNamesForAccounts = async (
  accounts: AccountRef[],
  known: Partial<LedgerNames> = {},
): Promise<LedgerNames> => {
  const attendeeIds = missingIds(
    accounts,
    known.attendees?.names,
    ATTENDEE,
    BUSINESS_COST,
  );
  const listingIds = missingIds(accounts, known.listings, REVENUE, COST);
  const modifierIds = missingIds(accounts, known.modifiers, MODIFIER);
  const { attendees, listings, modifiers } = await readPage({
    ...attendeeAndListingParts(attendeeIds, listingIds),
    modifiers: namesByIdsPart(tables.modifiers, modifierIds),
  });
  return {
    attendees: {
      kinds: completeNames(known.attendees?.kinds, attendees.kinds),
      names: completeNames(known.attendees?.names, attendees.names),
    },
    listings: completeNames(known.listings, listings),
    modifiers: completeNames(known.modifiers, modifiers),
  };
};

export const loadLedgerNames = (
  transfers: Transfer[],
  known?: Partial<LedgerNames>,
): Promise<LedgerNames> =>
  loadLedgerNamesForAccounts(accountsOf(transfers), known);
