import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { AttendeeBooking } from "#routes/admin/attendee-form-dates.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import {
  AttendeeBookingsTable,
  AttendeeOrderHistoryTable,
} from "#templates/admin/attendee-detail.tsx";
import {
  expectIncludesAll,
  expectListingRowQuantity,
} from "#test-utils/assertions.ts";

const booking = (
  overrides: Partial<AttendeeBooking> = {},
): AttendeeBooking => ({
  checkedIn: 0,
  date: "",
  endAt: null,
  listingActive: true,
  listingId: 1,
  listingName: "Test Listing",
  parentListingId: 0,
  quantity: 1,
  refunded: false,
  startAt: null,
  ...overrides,
});

const renderBookings = (bookings: AttendeeBooking[]): string =>
  String(AttendeeBookingsTable({ bookings }));

describe("AttendeeBookingsTable", () => {
  it("returns null when the attendee has no bookings", () => {
    // Null lets the caller drop the whole section.
    expect(AttendeeBookingsTable({ bookings: [] })).toBeNull();
  });

  it("lists each booked listing with a link, quantity, and total", () => {
    const html = renderBookings([
      booking({ listingId: 7, listingName: "Kayak", quantity: 2 }),
      booking({ listingId: 8, listingName: "Canoe", quantity: 3 }),
    ]);
    expectIncludesAll(html, [
      "Orders",
      'href="/admin/listing/7"',
      "Kayak",
      'href="/admin/listing/8"',
      "Canoe",
    ]);
    // Each listing's row shows its own quantity (Kayak→2, Canoe→3), so a
    // swapped grouping fails here, not just a wrong sum...
    expectListingRowQuantity(html, 7, 2);
    expectListingRowQuantity(html, 8, 3);
    // ...and the footer totals them (2 + 3); only the total cell holds 5.
    expectIncludesAll(html, [
      '<th colspan="2" scope="row">Total</th>',
      '<td class="col-quantity">5</td>',
    ]);
  });

  it("shows one row per order with its items, status, invoice, and value", () => {
    const html = String(
      AttendeeOrderHistoryTable({
        rows: [
          {
            checkedIn: 1,
            checkinsAttendeeId: 1,
            created: "2026-07-01T10:00:00Z",
            invoiceHref: "/admin/invoices/9",
            invoiceLabel: "9 — New",
            items: [{ listingId: 7, name: "Camp" }],
            orderHref: "/t/token-42",
            orderValue: "TOKEN-42",
            quantity: 2,
            statusName: "Confirmed",
            totalValue: 1500,
          },
          {
            checkedIn: 0,
            checkinsAttendeeId: null,
            created: "2026-06-01T10:00:00Z",
            invoiceHref: null,
            invoiceLabel: null,
            items: [{ listingId: 8, name: "Canoe" }],
            orderHref: "/admin/attendees/43",
            orderValue: "#43",
            quantity: 5,
            statusName: null,
            totalValue: 500,
          },
        ],
      }),
    );
    expectIncludesAll(html, [
      "Order",
      "Ordered",
      "Items ordered",
      "Quantity",
      "Checked in",
      "Status",
      "Invoice",
      "Total value",
      'href="/t/token-42"',
      "TOKEN-42",
      "Camp",
      'href="/admin/listing/7"',
      "1/2",
      'data-attendee-checkins="1"',
      'data-attendee-checkins-title="Manage check-ins"',
      "0/5",
      "Confirmed",
      'href="/admin/invoices/9"',
      "£15",
      'href="/admin/attendees/43"',
      "#43",
      "Canoe",
      'href="/admin/listing/8"',
    ]);
    assert(!html.includes("2× Camp"));
    assert(!html.includes("1× Canoe"));
    assert(!html.includes('data-attendee-checkins="43"'));
  });

  it("leaves the checked-in count as text when the order has no places", () => {
    const html = String(
      AttendeeOrderHistoryTable({
        rows: [
          {
            checkedIn: 0,
            checkinsAttendeeId: 1,
            created: "2026-07-01T10:00:00Z",
            invoiceHref: null,
            invoiceLabel: null,
            items: [],
            orderHref: "/admin/attendees/1",
            orderValue: "#1",
            quantity: 0,
            statusName: null,
            totalValue: 0,
          },
        ],
      }),
    );
    assertStringIncludes(html, "0/0");
    assert(!html.includes("data-attendee-checkins"));
  });

  it("formats the date range for a dated (daily) booking", () => {
    const html = renderBookings([
      booking({
        endAt: "2026-06-03T00:00:00Z",
        startAt: "2026-06-01T00:00:00Z",
      }),
    ]);
    assertStringIncludes(
      html,
      formatDateRangeLabel("2026-06-01T00:00:00Z", "2026-06-03T00:00:00Z"),
    );
  });

  it("shows an em dash in the date cell when a booking has no date", () => {
    // A standard (fixed-date) booking carries no start date; the status badge
    // proves the only em dash present is the date fallback.
    const html = renderBookings([booking({ checkedIn: 1, startAt: null })]);
    expectIncludesAll(html, ["Checked in", "—"]);
  });

  it("marks an inactive listing", () => {
    assertStringIncludes(
      renderBookings([booking({ listingActive: false })]),
      "(Inactive)",
    );
    assert(
      !renderBookings([booking({ listingActive: true })]).includes(
        "(Inactive)",
      ),
    );
  });

  it("annotates a folded child row with the parent it was chosen under", () => {
    // The child's parentListingId points at the parent, which is booked in the
    // same order — so its name resolves from the sibling row. A parent id of
    // the lowest possible value keeps the "has a parent" check honest.
    const html = renderBookings([
      booking({ listingId: 1, listingName: "Base unit" }),
      booking({
        listingId: 8,
        listingName: "Add-on",
        parentListingId: 1,
      }),
    ]);
    assertStringIncludes(
      html,
      '<div class="muted small">Add-on chosen under Base unit</div>',
    );
  });

  it("a plain booking shows no add-on annotation", () => {
    const html = renderBookings([
      booking({ listingId: 7, listingName: "Base unit" }),
    ]);
    assert(!html.includes("Add-on chosen under"));
    assert(!html.includes("Includes add-on"));
  });

  it("annotates a parent row with the add-on children folded under it (#5)", () => {
    // The reverse of "chosen under": the parent row lists every child booked
    // against it in this order, so the relationship reads both ways. Children
    // pointed at the lowest possible parent id keep the fold's check honest.
    const html = renderBookings([
      booking({ listingId: 1, listingName: "Base unit" }),
      booking({ listingId: 8, listingName: "Paddle", parentListingId: 1 }),
      booking({ listingId: 9, listingName: "Helmet", parentListingId: 1 }),
    ]);
    expectIncludesAll(html, [
      '<div class="muted small">Includes add-on: Paddle, Helmet</div>',
      // The children still show their own "chosen under" annotation.
      '<div class="muted small">Add-on chosen under Base unit</div>',
    ]);
  });

  it("falls back to the parent id when its row is absent from the order", () => {
    // Defensive: a child whose parent row is not in this attendee's set still
    // labels the pairing rather than dropping it silently.
    const html = renderBookings([
      booking({ listingId: 8, listingName: "Add-on", parentListingId: 7 }),
    ]);
    assertStringIncludes(html, "Add-on chosen under #7");
  });

  it("falls back to an em dash when a booking has no status", () => {
    // Dated so the only em dash can come from the empty status cell.
    const html = renderBookings([
      booking({
        checkedIn: 0,
        endAt: "2026-06-02T00:00:00Z",
        refunded: false,
        startAt: "2026-06-01T00:00:00Z",
      }),
    ]);
    assertStringIncludes(html, "—");
    // With a start date, the date cell renders words, so this one em dash
    // can only be the status column's fallback.
    assert(!html.includes("Checked in"));
    assert(!html.includes("Refunded"));
  });
});
