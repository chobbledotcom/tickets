/**
 * Public balance-payment routes: GET /pay/:token shows a PII-free recap and a
 * pay button. POST /pay/:token starts a checkout for the outstanding balance.
 *
 * The token only carries the attendee id (HMAC-signed). The amount due is read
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
import { methodNotAllowed, publicPageResponse } from "#routes/response.ts";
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
  balanceRetryPage,
  balanceSettledPage,
} from "#templates/public/balance.tsx";

/** An attendee with an outstanding, payable reservation balance. */
type Outstanding = {
  attendeeId: number;
  amount: number;
  firstListingId: number;
  summary: OrderSummary;
};

const withOutstanding = async (
  token: string,
  method: "GET" | "POST",
  fn: (out: Outstanding) => Promise<Response>,
): Promise<Response> => {
  const payload = await verifyBalanceToken(token);
  const state = payload ? await getAttendeeBalanceState(payload.a) : null;
  if (!payload || !state) {
    return publicPageResponse(balanceInvalidPage, 404);
  }
  // A settled order is a valid recap, but it cannot start another payment.
  const notPayableStatus = method === "GET" ? 200 : 409;
  // Any attendee who still owes money can pay it online — the balance to
  // collect is what is outstanding, whatever status the booking sits in.
  if (state.remainingBalance <= 0) {
    return publicPageResponse(balanceSettledPage, notPayableStatus);
  }
  const summary = await getAttendeeOrderSummary(payload.a);
  // Publicly payable only when the attendee has ≥1 real (quantity > 0) line to
  // pay into — a no-quantity-only attendee cannot be paid into a ghost. The
  // checkbox save and merge writers already clear such a balance. This guards
  // stale links and is why the order summary excludes quantity-0 lines. Say so
  // honestly rather than claiming the link is invalid.
  const [firstLine] = summary.lines;
  if (!firstLine) {
    return publicPageResponse(balanceNoItemsPage, notPayableStatus);
  }
  return fn({
    amount: state.remainingBalance,
    attendeeId: payload.a,
    firstListingId: firstLine.listingId,
    summary,
  });
};

const renderBalance = async (
  token: string,
  { amount, summary }: Outstanding,
  error?: string,
  status = 200,
): Promise<Response> => {
  await signCsrfToken();
  const lines = await orderLineItems(
    summary.lines,
    t("public_balance.package"),
  );
  const recap = {
    depositPaid: summary.depositPaid,
    fullPrice: summary.fullPrice,
    lines,
  };
  return publicPageResponse(
    () => balancePaymentPage(token, amount, recap, error),
    status,
  );
};

/** POST /pay/:token — start a fee-free checkout for the balance. */
const handleBalancePost = (
  request: Request,
  token: string,
): Promise<Response> =>
  withCsrfForm(
    request,
    (error, status) =>
      publicPageResponse(() => balanceRetryPage(token, error), status),
    () =>
      withOutstanding(token, "POST", (outstanding) => {
        const { amount, attendeeId, firstListingId } = outstanding;
        const intent: CheckoutIntent = {
          address: "",
          balanceAttendeeId: attendeeId,
          date: null,
          email: "",
          feeSubtotal: 0,
          items: [
            {
              listingId: firstListingId,
              name: "Remaining balance",
              // A balance payment settles money already owed. It buys no plan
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
        return runCheckoutFlow("balance", request, intent, (error, status) =>
          renderBalance(token, outstanding, error, status),
        );
      }),
  );

/** Dispatch /pay/:token (GET recap, POST checkout). */
export const routeBalance: PathMethodRoute = (request, path, method) => {
  if (!/^\/pay\/[^/]+$/.test(path)) return Promise.resolve(null);
  const token = path.slice("/pay/".length);
  if (method === "GET") {
    return withOutstanding(token, method, (out) => renderBalance(token, out));
  }
  if (method === "POST") return handleBalancePost(request, token);
  return Promise.resolve(methodNotAllowed(["GET", "POST"]));
};
