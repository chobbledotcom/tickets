/** The public invoice share page: frozen body, live status, pay link. */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { settleAttendeeBalance } from "#db/attendees/balance.ts";
import { handleRequest } from "#routes";
import { formatCurrency } from "#shared/currency/index.ts";
import { postAttendeePayment } from "#test/integration/server/ledger/helpers.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { createReservedAttendee, settle } from "#test-utils/balance.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  legacyInvoiceWithoutCustomer,
  storeInvoice,
} from "#test-utils/invoices.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { mockRequest } from "#test-utils/request.ts";
import { adminFormPost } from "#test-utils/session.ts";

const getShare = (token: string): Promise<Response> =>
  handleRequest(mockRequest(`/invoice/${token}`));

describeWithEnv("server (public invoice page)", { db: true }, () => {
  it("shows the frozen body, the status, and a pay form", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const { shareToken } = await storeInvoice(attendeeId);

    const read = () => getShare(shareToken);
    const { calls, result: response } = await measureWarmRequest(read, read);
    expect(calls).toBeLessThanOrEqual(3);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const html = await response.text();
    expectIncludesAll(html, [
      "Frozen invoice",
      "Status: New",
      // The same pay button the balance page renders, with the amount it charges.
      `Pay ${formatCurrency(1500)} now`,
      'action="/pay/bal1.',
      'class="inline"',
    ]);
    // The frozen body owns the page's headings, so the page adds none.
    expect(html).not.toContain("<h1>");
  });

  it("stops offering payment once the balance is paid", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const { shareToken } = await storeInvoice(attendeeId);
    await settleAttendeeBalance(
      attendeeId,
      1500,
      settle("invoice-share-settle"),
    );

    const html = await (await getShare(shareToken)).text();

    assertStringIncludes(html, "Status: Paid");
    expect(html).not.toContain("Pay ");
  });

  it("shows a cancelled invoice without a pay form", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const { invoice, shareToken } = await storeInvoice(attendeeId);
    await adminFormPost(`/admin/invoices/${invoice.id}/cancel`, {});

    const html = await (await getShare(shareToken)).text();

    assertStringIncludes(html, "Status: Cancelled");
    expect(html).not.toContain(`action="/pay/`);
  });

  it("a new invoice with nothing owing offers no payment", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const { shareToken } = await storeInvoice(attendeeId);
    await postAttendeePayment(attendeeId, "15.00");

    const html = await (await getShare(shareToken)).text();

    assertStringIncludes(html, "Status: New");
    expect(html).not.toContain(`action="/pay/`);
  });

  it("an unknown token is not found", async () => {
    expect((await getShare("not-a-real-token")).status).toBe(404);
  });

  it("an empty token is not found", async () => {
    expect((await handleRequest(mockRequest("/invoice/"))).status).toBe(404);
  });

  it("a legacy invoice without a customer has no share page", async () => {
    const { shareToken } = await legacyInvoiceWithoutCustomer();

    expect((await getShare(shareToken)).status).toBe(404);
  });
});
