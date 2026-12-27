/**
 * Loader for the attendee Ledger tab: the plain-language order summary, the
 * shared account statement (the source of truth), the balance path, and the
 * activity history. The balance collects through a customer pay link
 * or offline guidance. Rendered by the attendee entity page
 * (attendee-page.ts). The tab is owner-only, matching the money-exposing
 * standalone /admin/ledger routes.
 */

import { attendeeAccount } from "#accounting/accounts.ts";
import {
  type AttendeeBalanceState,
  attendeeOrderSummaryPart,
} from "#db/attendees/balance.ts";
import { readPage } from "#db/fill-together.ts";
import type { PageCtx } from "#features/admin/entity-pages.ts";
import { accountLedgerPart } from "#features/admin/ledger/statements.ts";
import { invoiceCreatePath } from "#features/invoices/attendee-link.ts";
import { signBalanceToken } from "#shared/balance-link.ts";
import { isPaymentsEnabled } from "#shared/config.ts";
import { computeReservationDeposit } from "#shared/reservation-amount.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  attendeeBannerPart,
  type CustomerRecord,
} from "./attendee-overview-data.ts";

export type CustomerMoneyRecord = CustomerRecord & {
  readonly balance: AttendeeBalanceState;
  readonly canCreateInvoice: boolean;
};

/** The record already holds the status, balance and invoice decision. */
export const loadAttendeeLedger = async (
  record: CustomerMoneyRecord,
  ctx: PageCtx,
) => {
  const { attendee, statuses, balance, canCreateInvoice } = record;
  const key = await requireRequestPrivateKey();
  const account = attendeeAccount(attendee.id);
  const status = statuses.find(({ id }) => id === balance.statusId) ?? null;
  const [{ header, ledger, summary }, token] = await Promise.all([
    readPage({
      header: attendeeBannerPart(record, key),
      ledger: accountLedgerPart(account, {
        attendees: {
          kinds: new Map([[attendee.id, attendee.kind]]),
          names: new Map([[attendee.id, attendee.name]]),
        },
        listings: record.listingNames,
      }),
      summary: attendeeOrderSummaryPart(record),
    }),
    signBalanceToken(attendee.id),
  ]);

  const deposit = status?.isReservation
    ? computeReservationDeposit(
        status.reservationAmount,
        summary.reservationSubtotal,
        summary.totalQuantity,
      )
    : 0;

  return {
    banner: header.banner,
    details: {
      activityHref: ctx.tabHref("activity"),
      deposit,
      fullLedgerHref: `/admin/ledger/${account.type}/${account.id}`,
      invoiceHref: canCreateInvoice ? invoiceCreatePath(attendee.id) : null,
      ledger,
      link: `${ctx.baseUrl}/pay/${token}`,
      paymentsEnabled: isPaymentsEnabled(),
      remainingBalance: balance.remainingBalance,
      returnUrl: ctx.returnUrl,
      status,
      summary,
    },
  };
};
