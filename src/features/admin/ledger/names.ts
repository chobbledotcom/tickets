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
import { mapNotNullish, unique } from "#fp";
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

const referencedAccountIds = (
  accounts: AccountRef[],
  type: RowAccountType,
): number[] =>
  unique(
    mapNotNullish((account: AccountRef) =>
      account.type === type ? Number(account.id) : null,
    )(accounts),
  );

export const accountsOf = (transfers: Transfer[]): AccountRef[] =>
  transfers.flatMap((transfer) => [transfer.source, transfer.destination]);

export const loadLedgerNamesForAccounts = (
  accounts: AccountRef[],
): Promise<LedgerNames> => {
  const attendeeIds = unique([
    ...referencedAccountIds(accounts, ATTENDEE),
    ...referencedAccountIds(accounts, BUSINESS_COST),
  ]);
  const listingIds = unique([
    ...referencedAccountIds(accounts, REVENUE),
    ...referencedAccountIds(accounts, COST),
  ]);
  const modifierIds = referencedAccountIds(accounts, MODIFIER);
  return readPage({
    ...attendeeAndListingParts(attendeeIds, listingIds),
    modifiers: namesByIdsPart(tables.modifiers, modifierIds),
  });
};

export const loadLedgerNames = (transfers: Transfer[]): Promise<LedgerNames> =>
  loadLedgerNamesForAccounts(accountsOf(transfers));
