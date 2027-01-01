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
import { combinePageParts } from "#db/fill-together.ts";
import type { PageCtx } from "#features/admin/entity-pages.ts";
import { invoiceCreatePath } from "#features/invoices/attendee-link.ts";
import { accountLedgerPart } from "#features/ledger/statements.ts";
import { signBalanceToken } from "#shared/balance-link.ts";
import { isPaymentsEnabled } from "#shared/config.ts";
import { getRequestBaseUrl } from "#shared/request/context.ts";
import { computeReservationDeposit } from "#shared/reservation/amount.ts";
import type { CustomerRecord } from "./overview-data.ts";

export type CustomerMoneyRecord = CustomerRecord & {
  readonly balance: AttendeeBalanceState;
  readonly canCreateInvoice: boolean;
};

/** Stage 2 Ledger part: shares the Stage 2 batch with `postBannerPart` and
 * signs the pay-link token alongside the DB call. */
export const attendeeLedgerPart = (
  record: CustomerMoneyRecord,
  ctx: PageCtx,
) => {
  const { attendee, statuses, balance, canCreateInvoice } = record;
  const account = attendeeAccount(attendee.id);
  const status = statuses.find(({ id }) => id === balance.statusId) ?? null;
  const tokenPromise = signBalanceToken(attendee.id);
  const part = combinePageParts(
    {
      ledger: accountLedgerPart(account, {
        attendees: {
          kinds: new Map([[attendee.id, attendee.kind]]),
          names: new Map([[attendee.id, attendee.name]]),
        },
        listings: record.listingNames,
      }),
      summary: attendeeOrderSummaryPart(record),
    },
    async ({ ledger, summary }) => {
      const token = await tokenPromise;
      const deposit = status?.isReservation
        ? computeReservationDeposit(
            status.reservationAmount,
            summary.reservationSubtotal,
            summary.totalQuantity,
          )
        : 0;
      return {
        activityHref: ctx.tabHref("activity"),
        deposit,
        fullLedgerHref: `/admin/ledger/${account.type}/${account.id}`,
        invoiceHref: canCreateInvoice ? invoiceCreatePath(attendee.id) : null,
        ledger,
        link: `${getRequestBaseUrl()}/pay/${token}`,
        paymentsEnabled: isPaymentsEnabled(),
        remainingBalance: balance.remainingBalance,
        returnUrl: ctx.returnUrl,
        status,
        summary,
      };
    },
  );
  return { ...part, alongside: tokenPromise };
};
