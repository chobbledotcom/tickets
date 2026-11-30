/**
 * Public balance-payment routes: GET /pay/:token shows a PII-free recap and a
 * pay button; POST /pay/:token starts a checkout for the outstanding balance.
 *
 * The token only carries the attendee id (HMAC-signed); the amount due is read
 * live from plaintext columns, so no private key is needed here.
 */

import {
  getAttendeeBalanceState,
  getAttendeeOrderSummary,
  type OrderSummary,
} from "#db/attendees/balance.ts";
import { t } from "#i18n";
import { withCsrfForm } from "#routes/csrf.ts";
import { runCheckoutFlow } from "#routes/public/ticket-payment.ts";
import { publicPageResponse } from "#routes/response.ts";
import type { PathMethodRoute } from "#routes/types.ts";
import { verifyBalanceToken } from "#shared/balance-link.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { orderLineItems } from "#shared/order-line-items.ts";
import type { CheckoutIntent } from "#shared/payments.ts";
import { NO_TAX } from "#shared/tax/types.ts";
import {
  balanceInvalidPage,
  balanceNoItemsPage,
  balancePaymentPage,
  balanceSettledPage,
} from "#templates/public/balance.tsx";

/** An attendee with an outstanding, payable reservation balance. */
type Outstanding = {
  attendeeId: number;
  amount: number;
  summary: OrderSummary;
};

/**
 * Verify the token, load the outstanding balance, and run `fn` with it.
 * Returns the not-payable page when the token is invalid, the attendee is
 * unknown, or there's nothing left to pay.
 */
const withOutstanding = async (
  token: string,
  fn: (out: Outstanding) => Promise<Response>,
): Promise<Response> => {
  const payload = await verifyBalanceToken(token);
  const state = payload ? await getAttendeeBalanceState(payload.a) : null;
  if (!payload || !state) {
    return publicPageResponse(balanceInvalidPage);
  }
  // Any attendee who still owes money can pay it online — the balance to
  // collect is what's outstanding, whatever status the booking sits in.
  if (state.remainingBalance <= 0) {
    return publicPageResponse(balanceSettledPage);
  }
  const summary = await getAttendeeOrderSummary(payload.a);
  // Publicly payable only when the attendee has ≥1 real (quantity > 0) line to
  // pay into — a no-quantity-only attendee can't be paid into a ghost. (The
  // checkbox save / merge writer already clear such a balance; this guards stale
  // links and is why the order summary excludes quantity-0 lines.) Say so
  // honestly rather than claiming the link is invalid.
  if (summary.lines.length === 0) {
    return publicPageResponse(balanceNoItemsPage);
  }
  return fn({ amount: state.remainingBalance, attendeeId: payload.a, summary });
};

/** GET /pay/:token — render the recap + pay button. */
const handleBalanceGet = (token: string): Promise<Response> =>
  withOutstanding(token, async ({ amount, summary }) => {
    await signCsrfToken();
    const lines = await orderLineItems(
      summary.lines,
      t("public_balance.package"),
    );
    return publicPageResponse(() =>
      balancePaymentPage(token, amount, {
        depositPaid: summary.depositPaid,
        fullPrice: summary.fullPrice,
        lines,
      }),
    );
  });

/** POST /pay/:token — create a fee-free checkout for the balance and redirect.
 * Any failure, a missing provider included, shows the not-payable page. */
const handleBalancePost = (
  request: Request,
  token: string,
): Promise<Response> =>
  withCsrfForm(
    request,
    () => publicPageResponse(balanceInvalidPage),
    () =>
      withOutstanding(token, ({ amount, attendeeId, summary }) => {
        const intent: CheckoutIntent = {
          address: "",
          balanceAttendeeId: attendeeId,
          date: null,
          email: "",
          feeSubtotal: 0,
          items: [
            {
              // withOutstanding refuses an attendee with no real line, so the
              // order summary always has at least one (real) line here.
              listingId: summary.lines[0]!.listingId,
              name: "Remaining balance",
              // A balance payment settles money already owed; it buys no plan
              // months, whatever the referenced listing sells.
              purchaseUnit: { kind: "tickets" },
              quantity: 1,
              slug: "balance",
              unitPrice: amount,
            },
          ],
          name: "Balance payment",
          phone: "",
          special_instructions: "",
          taxPolicy: NO_TAX,
        };
        return runCheckoutFlow("balance", request, intent, () =>
          publicPageResponse(balanceInvalidPage),
        );
      }),
  );

/** Dispatch /pay/:token (GET recap, POST checkout). An empty/invalid token
 * simply renders the not-valid page from the handlers. */
export const routeBalance: PathMethodRoute = (request, path, method) => {
  if (!path.startsWith("/pay/")) return Promise.resolve(null);
  const token = path.slice("/pay/".length);
  if (method === "GET") return handleBalanceGet(token);
  if (method === "POST") return handleBalancePost(request, token);
  return Promise.resolve(null);
};
