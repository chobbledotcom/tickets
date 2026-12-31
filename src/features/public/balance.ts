/**
 * Public balance-payment routes: GET /pay/:token shows a PII-free recap and a
 * pay button. POST /pay/:token starts a checkout for the outstanding balance.
 *
 * The token only carries the attendee id (HMAC-signed). The amount due is read
 * live from plaintext columns, so no private key is needed here.
 */

import {
  balanceStatePart,
  type OrderSummary,
  storedOrderSummaryPart,
} from "#db/attendees/balance.ts";
import { readWhenPresent } from "#db/fill-together.ts";
import { withCsrfForm } from "#features/http/csrf.ts";
import { publicPageResponse } from "#features/http/response.ts";
import type { PathMethodRoute } from "#features/http/types.ts";
import { runCheckoutFlow } from "#features/public/ticket-payment.ts";
import { t } from "#i18n";
import { verifyBalanceToken } from "#shared/balance-link.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { orderLineItems } from "#shared/order/line-items.ts";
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
  firstListingId: number;
  summary: OrderSummary;
};

const withOutstanding = async (
  token: string,
  fn: (out: Outstanding) => Promise<Response>,
): Promise<Response> => {
  const payload = await verifyBalanceToken(token);
  if (!payload) return publicPageResponse(balanceInvalidPage);
  const loaded = await readWhenPresent(balanceStatePart(payload.a), {
    summary: storedOrderSummaryPart(payload.a),
  });
  if (!loaded) return publicPageResponse(balanceInvalidPage);
  const { primary: state, summary } = loaded;
  // Any attendee who still owes money can pay it online — the balance to
  // collect is what is outstanding, whatever status the booking sits in.
  if (state.remainingBalance <= 0) {
    return publicPageResponse(balanceSettledPage);
  }
  // Publicly payable only when the attendee has ≥1 real (quantity > 0) line to
  // pay into — a no-quantity-only attendee cannot be paid into a ghost. The
  // checkbox save and merge writers already clear such a balance. This guards
  // stale links and is why the order summary excludes quantity-0 lines. Say so
  // honestly rather than claiming the link is invalid.
  const [firstLine] = summary.lines;
  if (!firstLine) {
    return publicPageResponse(balanceNoItemsPage);
  }
  return fn({
    amount: state.remainingBalance,
    attendeeId: payload.a,
    firstListingId: firstLine.listingId,
    summary,
  });
};

/** GET /pay/:token — render the recap + pay button. */
const handleBalanceGet = (token: string): Promise<Response> =>
  withOutstanding(token, async ({ amount, summary }) => {
    await signCsrfToken();
    const lines = orderLineItems(summary.lines, t("public_balance.package"));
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
      withOutstanding(token, ({ amount, attendeeId, firstListingId }) => {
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
        return runCheckoutFlow("balance", request, intent, () =>
          publicPageResponse(balanceInvalidPage),
        );
      }),
  );

/** Dispatch /pay/:token (GET recap, POST checkout). An empty or invalid token
 * renders the not-valid page from the handlers. */
export const routeBalance: PathMethodRoute = (request, path, method) => {
  if (!path.startsWith("/pay/")) return Promise.resolve(null);
  const token = path.slice("/pay/".length);
  if (method === "GET") return handleBalanceGet(token);
  if (method === "POST") return handleBalancePost(request, token);
  return Promise.resolve(null);
};
