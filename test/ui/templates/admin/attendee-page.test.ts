import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import type { SystemNote } from "#db/notes/types.ts";
import {
  attendeeBanner,
  ContactHistory,
} from "#templates/admin/attendee-page.tsx";
import { PaymentDetails } from "#templates/admin/attendees.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { setupTestEncryptionKey } from "#test-utils/env.ts";
import { testAttendee } from "#test-utils/factories.ts";

const attendeeStatus = (
  overrides: Partial<AttendeeStatus> = {},
): AttendeeStatus => ({
  id: 1,
  isPaidDefault: false,
  isPublicDefault: true,
  isReservation: false,
  name: "Confirmed",
  reservationAmount: "0",
  sortOrder: 0,
  ...overrides,
});

const OWNER_NOTE: SystemNote = {
  created: "2026-07-11T10:00:00.000Z",
  entityId: 1,
  entityType: "attendee",
  id: 1,
  note: "Bring identification",
  type: "owner",
};

const renderBanner = (
  statuses: AttendeeStatus[],
  notes: SystemNote[] = [],
  isOwner = false,
): JSX.Element | null =>
  attendeeBanner({
    attendee: testAttendee({ status_id: 1 }),
    isOwner,
    notes,
    returnUrl: "/admin/attendees/1",
    statuses,
    warnings: { hiddenAnswers: [], warnings: [] },
  });

beforeAll(setupTestEncryptionKey);

describe("attendee page blocks", () => {
  it("keeps each contact record as a semantic section", () => {
    const html = String(
      ContactHistory({
        attendee: testAttendee({ email: "jane@example.com" }),
        contactRecords: {
          email: {
            hashParam: "email-hash",
            record: {
              adminBookingCount: 1,
              adminNotes: "Private note",
              contactCount: 2,
              lastContact: "",
              lastSubject: "",
              publicBookingCount: 3,
              sentCount: 0,
              visits: 4,
            },
          },
          phone: null,
        },
      }),
    );

    expect(html).toMatch(
      /^<section class="panel contact-history"><header class="panel-header"><h3>Contact History<\/h3><\/header>[\s\S]*<div class="contact-summary-stats">[\s\S]*<section class="panel-subsection"><div class="panel-subsection-header"><h4>Stats \/ notes for jane@example\.com<\/h4>[\s\S]*<div class="contact-notes-block"><span class="contact-notes-label">Note<\/span>[\s\S]*<\/section><\/div><\/section>$/,
    );
  });

  it("says there is no previous email contact when both counts are zero", () => {
    const html = String(
      ContactHistory({
        attendee: testAttendee({ email: "jane@example.com" }),
        contactRecords: {
          email: {
            hashParam: "email-hash",
            record: {
              adminBookingCount: 0,
              adminNotes: "",
              contactCount: 0,
              lastContact: "",
              lastSubject: "",
              publicBookingCount: 0,
              sentCount: 0,
              visits: 0,
            },
          },
          phone: null,
        },
      }),
    );
    expectIncludesAll(html, ["No previous email contact."]);
    assert(!html.includes("Emails from customer"));
    assert(!html.includes("Emails to customer"));
  });

  it("omits the banner when the attendee has one status and no notes", () => {
    expect(renderBanner([attendeeStatus()])).toBeNull();
  });

  it("keeps the status and notes in one related banner block", () => {
    const html = String(
      renderBanner(
        [
          attendeeStatus(),
          attendeeStatus({
            id: 2,
            isPaidDefault: true,
            isPublicDefault: false,
            name: "Paid",
            sortOrder: 1,
          }),
        ],
        [OWNER_NOTE],
      ),
    );

    expect(html).toMatch(
      /^<div class="page-block attendee-banner"><div class="prose attendee-status"><h2>Status: Confirmed<\/h2><\/div><section class="attendee-notes">[\s\S]*<p>Bring identification<\/p>[\s\S]*<\/section><\/div>$/,
    );
  });

  it("keeps notes visible when there is only one status", () => {
    const html = String(renderBanner([attendeeStatus()], [OWNER_NOTE]));

    expect(html).toMatch(
      /^<div class="page-block attendee-banner"><section class="attendee-notes">[\s\S]*<p>Bring identification<\/p>[\s\S]*<\/section><\/div>$/,
    );
    assert(!html.includes("attendee-status"));
  });

  it("keeps a note's ledger link for owners but demotes it for other admins", () => {
    const ledgerNote: SystemNote = {
      ...OWNER_NOTE,
      note: "Refunded. Please check the [ledger](/admin/ledger/attendee/1).",
      type: "system",
    };
    // The ledger pages are owner-only, so a non-owner's note renders the
    // words without the link — a rendered link is a promise that it works.
    const staffHtml = String(renderBanner([attendeeStatus()], [ledgerNote]));
    assertStringIncludes(staffHtml, "check the ledger");
    assert(!staffHtml.includes('href="/admin/ledger/attendee/1"'));

    const ownerHtml = String(
      renderBanner([attendeeStatus()], [ledgerNote], true),
    );
    assertStringIncludes(ownerHtml, 'href="/admin/ledger/attendee/1"');
  });

  it("omits the payment block when the attendee has no payment", () => {
    expect(
      PaymentDetails({
        attendee: testAttendee({ payment_id: "" }),
        refresh: { kind: "none" },
        showBalanceLink: true,
      }),
    ).toBeNull();
  });

  it("shows indexed payment recovery without a legacy payment id", () => {
    const html = String(
      PaymentDetails({
        attendee: testAttendee({ id: 7, payment_id: "" }),
        refresh: {
          kind: "available",
          url: "/admin/attendees/7/refresh-payment",
        },
        showBalanceLink: true,
      }),
    );

    expectIncludesAll(html, [
      "Payment Details",
      'action="/admin/attendees/7/refresh-payment"',
    ]);
    assert(!html.includes("Payment ID:"));
  });

  it("does not promise refresh for an unindexed legacy payment", () => {
    const html = String(
      PaymentDetails({
        attendee: testAttendee({ id: 8, payment_id: "pi_legacy" }),
        refresh: { kind: "none" },
        showBalanceLink: true,
      }),
    );

    assertStringIncludes(html, "pi_legacy");
    assert(!html.includes("/refresh-payment"));
  });

  it("explains an older provider-unknown payment without a dead form", () => {
    const message = "This older payment needs manual recovery.";
    const html = String(
      PaymentDetails({
        attendee: testAttendee({ id: 9, payment_id: "" }),
        refresh: { kind: "unavailable", message },
        showBalanceLink: true,
      }),
    );

    expectIncludesAll(html, ["Payment Details", message]);
    assert(!html.includes("/refresh-payment"));
  });
});
