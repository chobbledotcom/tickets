import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { AttendeeBooking } from "#features/admin/attendee-form-dates.ts";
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

/* jscpd:ignore-start -- static test data, not code */
const ORDER_HISTORY_HTML = [
  "Order",
  "Ordered",
  "Items ordered",
  "Quantity",
  "Checked in",
  "Status",
  "Total value",
  'href="/admin/attendees/42"',
  "#42",
  "Camp",
  'href="/admin/listing/7"',
  ', <a href="/admin/listing/9">Tent</a>',
  "1/3",
  "0/5",
  '<td class="col-status">Confirmed</td>',
  '<td class="col-amount">£15</td>',
  'href="/admin/attendees/43"',
  "#43",
  "Canoe",
  'href="/admin/listing/8"',
];
/* jscpd:ignore-end */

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
      "This order",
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

  it("shows the other orders and their check-ins, status and value", () => {
    const html = String(
      AttendeeOrderHistoryTable({
        rows: [
          {
            attendeeId: 42,
            created: "2026-07-01T10:00:00Z",
            items: [
              { checkedIn: 1, listingId: 7, name: "Camp", quantity: 2 },
              { checkedIn: 0, listingId: 9, name: "Tent", quantity: 1 },
            ],
            statusName: "Confirmed",
            totalValue: 1500,
          },
          {
            attendeeId: 43,
            created: "2026-06-01T10:00:00Z",
            items: [{ checkedIn: 0, listingId: 8, name: "Canoe", quantity: 5 }],
            statusName: null,
            totalValue: 500,
          },
        ],
        total: 2,
      }),
    );
    expectIncludesAll(html, ORDER_HISTORY_HTML);
    assert(!html.includes("Showing the latest"));
    expect(AttendeeOrderHistoryTable({ rows: [], total: 0 })).toBeNull();
  });

  it("formats the date range for a dated (daily) booking", () => {
    const html = renderBookings([
      booking({
        endAt: "2026-06-03T00:00:00Z",
        startAt: "2026-06-01T00:00:00Z",
      }),
    ]);
    assertStringIncludes(html, "<td>1 Jun 26 – 2 Jun 26</td>");
  });

  it("shows one day without a time when an order line has no end date", () => {
    const html = renderBookings([booking({ startAt: "2026-01-02" })]);
    assertStringIncludes(html, "<td>2 Jan 26</td>");
  });

  it("shows an em dash in the date cell when a booking has no date", () => {
    const html = renderBookings([booking({ checkedIn: 1, startAt: null })]);
    assertStringIncludes(html, "<td>—</td>");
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

  it("distinguishes check-in counts and keeps refunds beside the item", () => {
    const html = renderBookings([
      booking({ listingName: "Canoe", refunded: true }),
      booking({ checkedIn: 3, quantity: 3 }),
      booking({ checkedIn: 2, quantity: 3 }),
      booking({ quantity: 0 }),
    ]);
    expectIncludesAll(html, [
      '<th class="col-checkin">Checked in</th>',
      'Canoe</a> <span class="badge danger">Refunded</span></td>',
    ]);
    expect(html.match(/<td class="col-checkin">.*?<\/td>/g)).toEqual([
      '<td class="col-checkin"><span class="badge danger">No</span></td>',
      '<td class="col-checkin"><span class="badge-ok">Yes</span></td>',
      '<td class="col-checkin"><span class="badge-warning">2/3</span></td>',
      '<td class="col-checkin"><span class="muted small">No quantity</span></td>',
    ]);
  });
});
