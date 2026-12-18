// effects: pure
import { businessCostAccount, costAccount } from "#accounting/accounts.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { adminDestinationAllowed, adminPath } from "#shared/admin-surface.ts";
import type { AccountRef } from "#shared/ledger/types.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";

export const accountStatementPath = ({ type, id }: AccountRef): string =>
  adminPath("ledgerAccount", { ref: id, type });

/** The full-ledger view scoped to one listing's revenue and servicing costs. */
/* jscpd:ignore-start -- one-line template string coincidence */
export const listingLedgerHref = (listingId: number): string =>
  `/admin/ledger?listing=${listingId}`;
/* jscpd:ignore-end */

/** A deleted listing still has a cost statement, but no listing filter. */
export const serviceCostLedgerHref = (
  eventId: number,
  listingId: number | null,
  listingExists: boolean,
  surface: AdminSurfaceContext,
): string | null => {
  const destination =
    listingId !== null && listingExists ? "ledger" : "ledgerAccount";
  if (!adminDestinationAllowed(destination, surface)) return null;
  if (listingId === null)
    return accountStatementPath(businessCostAccount(eventId));
  return listingExists
    ? listingLedgerHref(listingId)
    : accountStatementPath(costAccount(listingId));
};

/** One manual transfer's edit form, returning the operator to where they came
 * from. */
export const ledgerEntryEditHref = (
  transferId: number,
  returnUrl: string,
): string =>
  withReturnUrl(`/admin/ledger/entries/${transferId}/edit`, returnUrl);

/** The add-entry form for one account, returning the operator to where they
 * came from. */
export const ledgerEntryAddHref = (
  account: AccountRef,
  returnUrl: string,
): string =>
  withReturnUrl(`/admin/ledger/${account.type}/${account.id}/add`, returnUrl);
