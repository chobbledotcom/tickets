import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { SystemNote } from "#db/notes/types.ts";
import { attendeeBanner, ContactHistory } from "#features/attendees/page.tsx";
import { PaymentDetails } from "#features/attendees/templates.tsx";
import type { AttendeeStatus } from "#features/statuses/db.ts";
import { withAdminRole, withOwnerRole } from "#test-utils/admin-page-test.ts";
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
  id: 1,
  note: "Bring identification",
  type: "owner",
};

const renderBanner = (
  statuses: AttendeeStatus[],
  notes: SystemNote[] = [],
  isOwner = false,
): JSX.Element | null =>
  withAdminRole(isOwner ? "owner" : "manager", () =>
    attendeeBanner({
      attendee: testAttendee({ status_id: 1 }),
      notes,
      returnUrl: "/admin/attendees/1",
      statuses,
      warnings: { hiddenAnswers: [], warnings: [] },
    }),
  );

const contactRecord = {
  adminBookingCount: 0,
  adminNotes: "",
  contactCount: 0,
  lastContact: "",
  lastSubject: "",
  publicBookingCount: 0,
  sentCount: 0,
  visits: 0,
};

const renderContactHistory = (
  email: Partial<typeof contactRecord> | null,
  phone: Partial<typeof contactRecord> | null = null,
): string =>
  String(
    ContactHistory({
      attendee: testAttendee({
        email: email ? "jane@example.com" : "",
        phone: phone ? "07700 900111" : "",
      }),
      contactRecords: {
        email: email && {
          hashParam: "email-hash",
          record: { ...contactRecord, ...email },
        },
        phone: phone && {
          hashParam: "phone-hash",
          record: { ...contactRecord, ...phone },
        },
      },
    }),
  );

beforeAll(setupTestEncryptionKey);

describe("attendee page blocks", () => {
  it("keeps visits, orders, messages and private notes with their contact", () => {
    const html = renderContactHistory(
      {
        adminBookingCount: 1,
        adminNotes: "Email note",
        contactCount: 2,
        lastSubject: "Email subject",
        publicBookingCount: 3,
        sentCount: 5,
        visits: 4,
      },
      {
        adminBookingCount: 7,
        adminNotes: "Phone note",
        contactCount: 6,
        lastSubject: "Phone subject",
        publicBookingCount: 8,
        sentCount: 10,
        visits: 9,
      },
    );
    const [heading, email, phone] = html.split("<h4>");
    expect(heading).not.toContain("<dt>");
    expectIncludesAll(email!, [
      "Stats / notes for jane@example.com",
      'href="/admin/history/email-hash"',
      "<dt>Visits</dt><dd>4</dd>",
      "<dt>Online orders</dt><dd>3</dd>",
      "<dt>Admin orders</dt><dd>1</dd>",
      "<dt>Emails from customer</dt><dd>5</dd>",
      "<dt>Emails to customer</dt><dd>2</dd>",
      "<dt>Last subject</dt><dd>Email subject</dd>",
      "Private notes",
      "<p>Email note</p>",
    ]);
    expectIncludesAll(phone!, [
      "Stats / notes for 07700 900111",
      'href="/admin/history/phone-hash"',
      "<dt>Visits</dt><dd>9</dd>",
      "<dt>Online orders</dt><dd>8</dd>",
      "<dt>Admin orders</dt><dd>7</dd>",
      "<dt>Text messages sent</dt><dd>6</dd>",
      "<dt>Text messages received</dt><dd>10</dd>",
      "<dt>Last subject</dt><dd>Phone subject</dd>",
      "<p>Phone note</p>",
    ]);
  });

  it("distinguishes no recorded email from a missing contact address", () => {
    const emptyHistory = renderContactHistory({ publicBookingCount: 3 });
    expectIncludesAll(emptyHistory, [
      "No emails recorded to or from this address.",
      "No phone number on file.",
      "<dt>Online orders</dt><dd>3</dd>",
    ]);
    expect(emptyHistory).not.toContain("Emails from customer");
    expect(emptyHistory).not.toContain("No email address on file.");
    const absent = renderContactHistory(null, { contactCount: 1 });
    expect(absent).toContain("No email address on file.");
    expect(absent).not.toContain("No emails recorded");
    expect(renderContactHistory({ sentCount: 1 })).not.toContain(
      "No emails recorded",
    );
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
      withOwnerRole(() =>
        PaymentDetails({
          attendee: testAttendee({ payment_id: "" }),
          refresh: { kind: "none" },
        }),
      ),
    ).toBeNull();
  });

  it("shows indexed payment recovery without a legacy payment id", () => {
    const html = withOwnerRole(() =>
      String(
        PaymentDetails({
          attendee: testAttendee({ id: 7, payment_id: "" }),
          refresh: {
            kind: "available",
            url: "/admin/attendees/7/refresh-payment",
          },
        }),
      ),
    );

    expectIncludesAll(html, [
      "Payment Details",
      'action="/admin/attendees/7/refresh-payment"',
    ]);
    assert(!html.includes("Payment ID:"));
  });

  it("does not promise refresh for an unindexed legacy payment", () => {
    const html = withOwnerRole(() =>
      String(
        PaymentDetails({
          attendee: testAttendee({ id: 8, payment_id: "pi_legacy" }),
          refresh: { kind: "none" },
        }),
      ),
    );

    assertStringIncludes(html, "pi_legacy");
    assert(!html.includes("/refresh-payment"));
  });

  it("explains an older provider-unknown payment without a dead form", () => {
    const message = "This older payment needs manual recovery.";
    const html = withOwnerRole(() =>
      String(
        PaymentDetails({
          attendee: testAttendee({ id: 9, payment_id: "" }),
          refresh: { kind: "unavailable", message },
        }),
      ),
    );

    expectIncludesAll(html, ["Payment Details", message]);
    assert(!html.includes("/refresh-payment"));
  });
});
