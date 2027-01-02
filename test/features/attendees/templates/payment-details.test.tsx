import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeEach, describe, it } from "@std/testing/bdd";
import {
  adminBlockedRefundAttendeePage,
  adminPaymentReviewPage,
  adminRefundAllAttendeesPage,
  adminRefundAttendeePage,
  adminResendNotificationPage,
  PaymentDetails,
} from "#features/attendees/templates.tsx";
import {
  setupAdminPageTest,
  withAdminRole,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testAttendee, testListingWithCount } from "#test-utils/factories.ts";

describe("attendee payment details panel", () => {
  beforeEach(setupAdminPageTest);

  it("renders nothing when there is no payment and no refresh control", () => {
    expect(
      withAdminRole("manager", () =>
        PaymentDetails({
          attendee: testAttendee(),
          refresh: { kind: "none" },
        }),
      ),
    ).toBeNull();
    expect(
      withOwnerRole(() =>
        PaymentDetails({
          attendee: testAttendee(),
          refresh: { kind: "none" },
        }),
      ),
    ).toBeNull();
  });

  it("names the payment, the amount paid, and the refund state", () => {
    const html = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: testAttendee({
            payment_id: "pi_123",
            price_paid: "1500",
          }),
          refresh: { kind: "none" },
        }),
      ),
    );
    expectIncludesAll(html, [
      '<header class="panel-header"><h3>Payment Details</h3></header>',
      "<dt>Payment ID:</dt><dd>pi_123</dd>",
      "<dt>Amount Paid:</dt><dd>£15</dd>",
      "<dt>Refund Status:</dt><dd>Not refunded</dd>",
    ]);
    // A fully paid attendee shows no outstanding balance line.
    assert(!html.includes("Balance outstanding"));
  });

  it("a hex-looking price parses as decimal, so nothing was paid", () => {
    // parseInt(x, 10) reads "0x1A" as 0; a zero radix would read it as 26.
    const html = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: testAttendee({ payment_id: "pi_hex", price_paid: "0x1A" }),
          refresh: { kind: "none" },
        }),
      ),
    );
    assertStringIncludes(html, "Payment ID");
    assert(!html.includes("Amount Paid"));
    // One minor unit still counts as paid.
    const penny = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: testAttendee({ payment_id: "pi_one", price_paid: "1" }),
          refresh: { kind: "none" },
        }),
      ),
    );
    assertStringIncludes(penny, "Amount Paid:");
  });

  it("the refunded state shows the refund badge", () => {
    const html = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: testAttendee({ payment_id: "pi_9", refunded: true }),
          refresh: { kind: "none" },
        }),
      ),
    );
    assertStringIncludes(html, "Refunded");
    assert(!html.includes("Not refunded"));
  });

  it("an outstanding balance links the ledger only for permitted viewers", () => {
    const owed = testAttendee({
      payment_id: "pi_5",
      remaining_balance: 400,
    });
    const linked = withOwnerRole(() =>
      String(
        PaymentDetails({
          attendee: owed,
          refresh: { kind: "none" },
        }),
      ),
    );
    expectIncludesAll(linked, [
      "<dt>Balance outstanding:</dt><dd>£4 — <a href=",
      '<a href="/admin/attendees/1/ledger">View money changes and payment link</a>',
    ]);

    const unlinked = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: owed,
          refresh: { kind: "none" },
        }),
      ),
    );
    assertStringIncludes(unlinked, "Balance outstanding");
    assert(!unlinked.includes("/ledger"));

    // One minor unit still counts as outstanding.
    const penny = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: testAttendee({
            payment_id: "pi_5",
            remaining_balance: 1,
          }),
          refresh: { kind: "none" },
        }),
      ),
    );
    assertStringIncludes(penny, "Balance outstanding");
  });

  it("a refresh control offers the refresh form or names the failure", () => {
    const refreshable = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: testAttendee({ payment_id: "pi_7" }),
          refresh: {
            kind: "available",
            url: "/admin/attendees/1/refresh-payment",
          },
        }),
      ),
    );
    expectIncludesAll(refreshable, [
      'class="inline"',
      'action="/admin/attendees/1/refresh-payment"',
      "Refresh payment status",
    ]);

    const failed = withAdminRole("manager", () =>
      String(
        PaymentDetails({
          attendee: testAttendee(),
          refresh: { kind: "unavailable", message: "Provider is unreachable." },
        }),
      ),
    );
    assertStringIncludes(failed, "Provider is unreachable.");
    assert(!failed.includes("refresh-payment"));
  });
});

describe("attendee refund confirmation pages", () => {
  beforeEach(setupAdminPageTest);

  it("the single-attendee refund page names the person and the warning", () => {
    const html = withOwnerRole(() =>
      adminRefundAttendeePage(
        // 0x1A parses as decimal 0 under radix 10: an unparsable-looking price
        // must not show as paid, which a zero radix would read as 26.
        { attendee: testAttendee({ payment_id: "pi_2", price_paid: "0x1A" }) },
      ),
    );
    expectIncludesAll(html, [
      "Refund Customer: John Doe",
      'action="/admin/attendees/1/refund"',
      "This will issue a full refund for this customer's payment",
      "<strong>Warning:</strong>",
    ]);
    assert(!html.includes("<strong>Amount Paid:</strong>"));
    // The refund confirm sits under the Home nav, not a section's.
    assertStringIncludes(html, '<a class="active" href="/admin/"');
  });

  it("the blocked refund page keeps the facts but sends nothing", () => {
    const blocked = withOwnerRole(() =>
      adminBlockedRefundAttendeePage({
        attendee: testAttendee({ payment_id: "pi_3", price_paid: "700" }),
      }),
    );
    expectIncludesAll(blocked, [
      "Refund Customer: John Doe",
      "<strong>Amount Paid:</strong> £7",
      "Customer Details",
    ]);
    // A disabled confirm page sends nothing: no form and no submit control.
    assert(!blocked.includes("<form"));
    assert(!blocked.includes('type="submit"'));
  });

  it("the payment-review page carries its identity and confirm word", () => {
    const html = withOwnerRole(() =>
      adminPaymentReviewPage({
        attendee: testAttendee({ payment_id: "pi_4", price_paid: "800" }),
        reviewIdentity: "case-88",
      }),
    );
    expectIncludesAll(html, [
      'action="/admin/attendees/1/payment-review"',
      'name="reviewIdentity"',
      "case-88",
      "type their name",
    ]);
    // The review page's details stay payment-blind: no amount line, even
    // though this attendee paid.
    assert(!html.includes("<strong>Amount Paid:</strong>"));
  });

  it("the resend-notification page is safe, paid-aware, and explains itself", () => {
    const html = withOwnerRole(() =>
      adminResendNotificationPage({
        attendee: testAttendee({ payment_id: "pi_6", price_paid: "1" }),
        // No webhook exists, so the page carries the email choice hidden.
        hasWebhook: false,
      }),
    );
    expectIncludesAll(html, [
      '<input name="resendSides" type="hidden" value="email">',
      "Re-send Notification: John Doe",
      'action="/admin/attendees/1/resend-notification"',
      "This will re-send the registration notification for this attendee.",
      "<strong>Note:</strong>",
      // One minor unit still shows as paid on the details block.
      "<strong>Amount Paid:</strong>",
    ]);
    // Re-sending is not a destructive action: no danger styling anywhere.
    assert(!html.includes('class="danger"'));
  });

  it("the resend-notification page offers the three send choices when a webhook exists", () => {
    const html = withOwnerRole(() =>
      adminResendNotificationPage({
        attendee: testAttendee(),
        hasWebhook: true,
      }),
    );

    expectIncludesAll(html, [
      "<p><strong>Choose what to re-send:</strong></p>" +
        '<label><input checked name="resendSides" type="radio" value="email">The email</label>' +
        '<label><input name="resendSides" type="radio" value="webhooks">The webhook</label>' +
        '<label><input name="resendSides" type="radio" value="both">The email and the webhook</label>',
    ]);
    // The radio carries the choice, so no hidden field repeats it.
    assert(!html.includes('type="hidden" value="email"'));
  });

  it("the refund-all page warns per the count and the blocker's reason", () => {
    const listing = testListingWithCount({ id: 5, name: "Camp" });
    const blocked = withOwnerRole(() =>
      adminRefundAllAttendeesPage(listing, {
        count: 3,
        kind: "unavailable",
        reason: "Two attendees still have payments in flight.",
      }),
    );
    expectIncludesAll(blocked, [
      "Refund All: Camp",
      "This will issue a full refund for all 3 customer(s)",
      "Two attendees still have payments in flight.",
    ]);

    const ready = withOwnerRole(() =>
      adminRefundAllAttendeesPage(listing, { count: 2, kind: "available" }),
    );
    expectIncludesAll(ready, [
      "all 2 customer(s)",
      'action="/admin/listing/5/refund-all"',
      '<a class="active" href="/admin/"',
    ]);
    assert(!ready.includes("payments in flight"));
  });

  it("the confirmation pages carry the owed-send pills beside the name", () => {
    // AttendeeDetails serves the refund, payment-review and re-send
    // confirmations, so the pills render there too. A person still owed a
    // send shows it at the decision point; a settled person never does.
    const flagged = testAttendee({
      email_owed: 1,
      email_pending: 1,
      webhooks_pending: 1,
    });
    const flaggedPages = withOwnerRole(() => [
      adminRefundAttendeePage({ attendee: flagged }),
      adminPaymentReviewPage({ attendee: flagged, reviewIdentity: "case-9" }),
      adminResendNotificationPage({ attendee: flagged, hasWebhook: true }),
    ]);
    for (const html of flaggedPages) {
      expectIncludesAll(html, ["Email not sent", "Webhooks not sent"]);
    }

    const settledPages = withOwnerRole(() => [
      adminRefundAttendeePage({ attendee: testAttendee() }),
      adminPaymentReviewPage({
        attendee: testAttendee(),
        reviewIdentity: "case-9",
      }),
      adminResendNotificationPage({
        attendee: testAttendee(),
        hasWebhook: true,
      }),
    ]);
    for (const html of settledPages) {
      assert(!html.includes("Email not sent"));
      assert(!html.includes("Webhooks not sent"));
    }
  });
});
