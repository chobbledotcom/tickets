/** Public invoice share page: GET /invoice/:token. */

import { getSharedInvoiceOrNull } from "#db/invoices.ts";
import { notFoundResponse, publicPageResponse } from "#features/response.ts";
import type { PathMethodRoute } from "#features/types.ts";
import { signBalanceToken } from "#shared/balance-link.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { openInvoiceBody } from "#shared/invoices/seal.ts";
import { invoiceSharePage } from "#templates/public/invoice.tsx";
import { applyNoindex } from "./types.ts";

const SHARE_PREFIX = "/invoice/";

const handleInvoiceGet = async (token: string): Promise<Response> => {
  const invoice = await getSharedInvoiceOrNull(token);
  if (!invoice) return notFoundResponse();
  const body = await openInvoiceBody(invoice.body, token);
  const amount = Number(invoice.amountDue);
  const payable = invoice.status === "new" && amount > 0;
  const payToken = payable ? await signBalanceToken(invoice.attendeeId) : null;
  if (payToken !== null) await signCsrfToken();
  return applyNoindex(
    await publicPageResponse(() =>
      invoiceSharePage({
        amount,
        body,
        invoice,
        payToken,
      }),
    ),
  );
};

/** Serve the share link. Any other method keeps its normal routing. */
export const routeInvoice: PathMethodRoute = (_request, path, method) => {
  if (method !== "GET" || !path.startsWith(SHARE_PREFIX)) {
    return Promise.resolve(null);
  }
  return handleInvoiceGet(path.slice(SHARE_PREFIX.length));
};
