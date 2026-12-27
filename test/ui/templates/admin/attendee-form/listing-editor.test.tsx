import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type {
  AttendeeFormLine,
  ParsedAttendeeForm,
} from "#features/admin/attendee-form-model.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { ListingEditor } from "#templates/admin/attendee-form/listing-editor.tsx";
import type { AttendeeFormTemplateData } from "#templates/admin/attendee-form/types.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { attendeeFormLine } from "#test-utils/attendee-form-factories.ts";
import { bookingRow, testListingWithCount } from "#test-utils/factories.ts";
import { formData } from "./fixtures.ts";

const parsed = (lines: AttendeeFormLine[]): ParsedAttendeeForm => ({
  address: "",
  dayCount: 1,
  email: "",
  lines,
  name: "Test",
  phone: "",
  returnUrl: "",
  special_instructions: "",
  startDate: "",
  statusId: null,
});

const data = (
  lines: AttendeeFormLine[],
  overrides: Partial<AttendeeFormTemplateData> = {},
): AttendeeFormTemplateData => formData(parsed(lines), overrides);

describe("ListingEditor", () => {
  beforeAll(setupAdminPageTest);

  it("shows every blank booking path and labels its source", () => {
    const html = String(
      ListingEditor({
        data: data(
          [
            attendeeFormLine(),
            attendeeFormLine({ listingId: 2, packageGroupId: 10 }),
            attendeeFormLine({ listingId: 3, packageGroupId: 11 }),
            attendeeFormLine({ listingId: 4, parentListingId: 20 }),
            attendeeFormLine({ listingId: 5, parentListingId: 21 }),
            attendeeFormLine({ listingId: 6, packageGroupId: 1 }),
            attendeeFormLine({ listingId: 7, parentListingId: 1 }),
          ],
          {
            packageNamesById: new Map([
              [10, "Weekend pass"],
              [1, "Day pass"],
            ]),
          },
        ),
      }),
    );

    assertStringIncludes(html, 'class="listing-editor show-all-listings"');
    assert(!html.includes('class="show-all-toggle"'));
    expectIncludesAll(html, [
      '<label class="show-all"><input class="package-paths-toggle" type="checkbox">',
      '<span class="muted small booking-path"> via Weekend pass</span>',
      "via Day pass",
      "via deleted package #11",
      "add-on under Main tour",
      "add-on under 1",
      '<tr class="attendee-line attendee-line-package-blank" data-listing-id="2" data-usual-price="0">',
      '<tr class="attendee-line attendee-line-empty" data-listing-id="1" data-usual-price="0">',
      'name="linePackage1"',
    ]);
    expect(html.match(/name="linePackage\d+"/g)).toHaveLength(3);
    assertStringIncludes(
      html,
      'class="line-qty" max="5" min="0" name="qty0" type="number" value="0"',
    );
    // A path with no booking has nothing checked in.
    expect(html).not.toContain("Checked in");
  });

  it("renders the running total only on the create form", () => {
    const lines = [attendeeFormLine()];
    const total =
      '<p class="attendee-total" data-attendee-total data-currency="GBP" data-tax-policy="{&quot;mode&quot;:&quot;none&quot;}" hidden>Total so far: <output></output></p>';
    assertStringIncludes(String(ListingEditor({ data: data(lines) })), total);
    expect(
      String(ListingEditor({ data: data(lines, { mode: "edit" }) })),
    ).not.toContain("data-attendee-total");
  });

  it("shows the Dates column only when a daily listing is in play", () => {
    const lines = [attendeeFormLine()];
    const fixed = String(ListingEditor({ data: data(lines) }));
    expect(fixed).not.toContain("<th>Dates</th>");
    expect(fixed).not.toContain("Fixed date");
    const mixed = String(
      ListingEditor({ data: data(lines, { hasDailyListings: true }) }),
    );
    expectIncludesAll(mixed, [
      "<th>Dates</th>",
      '<span class="muted small">Fixed date</span>',
    ]);
  });

  it("carries one lowest-value package path on its own", () => {
    // A package id of 1 keeps every "is this a package path?" check honest.
    const html = String(
      ListingEditor({
        data: data(
          [attendeeFormLine({ key: "p", listingId: 2, packageGroupId: 1 })],
          {
            packageNamesById: new Map([[1, "Day pass"]]),
          },
        ),
      }),
    );

    expectIncludesAll(html, [
      'class="package-paths-toggle"',
      "via Day pass",
      '<tr class="attendee-line attendee-line-package-blank" data-listing-id="2"',
      '<input name="linePackage0" type="hidden" value="1">',
    ]);
  });

  it("keeps a plain selected line booked without a stored booking", () => {
    // A quantity picked on the form (no stored booking yet) still counts as a
    // booked line, so the editor stays in its filtered shape.
    const html = String(
      ListingEditor({
        data: data([attendeeFormLine({ key: "s", quantity: 1 })]),
      }),
    );

    expectIncludesAll(html, [
      'class="listing-editor"',
      'class="show-all-toggle"',
      '<label class="show-all">',
      '<tr class="attendee-line" data-listing-id="1" data-usual-price="0">',
    ]);
    assert(!html.includes("attendee-line-empty"));
    assert(!html.includes("attendee-line-package-blank"));
  });

  it("gives create mode an agreed-price box per row", () => {
    const html = String(
      ListingEditor({
        data: data([attendeeFormLine({ key: "s", quantity: 1 })]),
      }),
    );
    expectIncludesAll(html, [
      "<th>Agreed price</th>",
      '<td class="attendee-line-price"><input aria-label="Agreed price for Test Listing" class="line-price" inputmode="decimal" min="0" name="price0" placeholder="0.00" step="0.01" title="Optional. Blank uses this row\'s usual price." type="number" value=""></td>',
    ]);
  });

  it("a zero package price placeholders zero, not the listing price", () => {
    const html = String(
      ListingEditor({
        data: data([
          attendeeFormLine({
            listing: testListingWithCount({ id: 9, unitPrice: 900 }),
            listingId: 9,
            packageGroupId: 4,
            packagePrice: 0,
          }),
        ]),
      }),
    );
    assertStringIncludes(html, 'placeholder="0.00"');
    assertStringIncludes(html, 'data-usual-price="0"');
    assert(!html.includes('placeholder="9.00"'));
  });

  it("edit mode has no agreed-price box", () => {
    const html = String(
      ListingEditor({
        data: data([attendeeFormLine({ key: "s", quantity: 1 })], {
          mode: "edit",
        }),
      }),
    );
    assert(!html.includes("Agreed price"));
    assert(!html.includes('name="price0"'));
  });

  it("keeps a paid daily booking visible with its notices", () => {
    const existingBooking = bookingRow({
      checked_in: 1,
      end_at: "2026-07-03T00:00:00Z",
      price_paid: 1500,
      refunded: 1,
      start_at: "2026-07-01T00:00:00Z",
    });
    const bookedLine = attendeeFormLine({
      existingBooking,
      fault: { code: "qty_max", max: 3 },
      key: "1|2026-07-01",
      listing: testListingWithCount({
        active: false,
        id: 1,
        listingType: "daily",
        maxQuantity: 3,
        name: "Summer camp",
      }),
      noQuantity: true,
      quantity: 2,
    });
    const html = String(
      ListingEditor({
        data: data(
          [
            bookedLine,
            attendeeFormLine({ key: "s", quantity: 1 }),
            attendeeFormLine({
              existingBooking: bookingRow(),
              key: "p",
              packageGroupId: 10,
              quantity: 1,
            }),
          ],
          {
            hasDailyListings: true,
            lineWarnings: new Map([[1, ["This booking is over capacity."]]]),
          },
        ),
      }),
    );

    expectIncludesAll(html, [
      'class="listing-editor"',
      '<label class="show-all"><input class="show-all-toggle" type="checkbox">',
    ]);
    expect(html.match(/class="attendee-line"/g)).toHaveLength(3);
    assert(!html.includes("attendee-line-empty"));
    assert(!html.includes("package-paths-toggle"));
    expectIncludesAll(html, [
      '<table class="line-editor">',
      'class="line-qty" max="3" min="0" name="qty0" type="number" value="2"',
      'class="line-qty" max="5" min="0" name="qty1" type="number" value="1"',
      '<span class="muted small">Shared dates</span>',
      `<div class="muted small">${formatDateRangeLabel("2026-07-01T00:00:00Z", "2026-07-03T00:00:00Z")}</div>`,
      '<div class="warning small" role="alert">This booking is over capacity.</div>',
      '<td class="attendee-line-qty">',
      "<th></th>",
      '<label class="small">',
      "Quantity must be at most 3.",
      "Checked in",
      "Refunded",
      "Inactive",
      'class="no-quantity-toggle" disabled name="noqty0"',
      'name="noqty0" title="Refund this line',
      'type="checkbox" value="1"',
      '<input name="lineListing0" type="hidden" value="1">',
      '<input name="lineKey0" type="hidden" value="1|2026-07-01">',
    ]);
  });

  it("keeps price errors visible without a booked row", () => {
    const lines = [
      attendeeFormLine({ fault: { code: "price_invalid" }, priceRaw: "-1" }),
      attendeeFormLine({
        fault: { code: "price_without_quantity" },
        packageGroupId: 4,
        priceRaw: "12.50",
      }),
    ];
    const html = String(ListingEditor({ data: data(lines) }));
    expectIncludesAll(html, [
      '<div autofocus class="error" role="alert" tabindex="-1">Enter the agreed price as an amount such as 12.50, or leave it blank.</div>',
      '<div autofocus class="error" role="alert" tabindex="-1">A price needs a quantity on the same row.</div>',
    ]);
    expect(html.match(/class="attendee-line"/g)).toHaveLength(2);
    assert(!html.includes("package-paths-toggle"));
  });

  it("keeps zero-quantity conflicted rows visible and shows reviewed dates without a live booking", () => {
    const html = String(
      ListingEditor({
        data: data(
          [
            attendeeFormLine({
              existingBooking: null,
              fault: {
                code: "conflict",
                message: "This listing was removed on another tab.",
              },
              key: "",
              listingId: 1,
              quantity: 0,
            }),
            attendeeFormLine({
              existingBooking: null,
              fault: {
                code: "conflict",
                message: "This package listing was removed.",
              },
              key: "",
              listingId: 2,
              packageGroupId: 4,
              quantity: 0,
            }),
            attendeeFormLine({
              existingBooking: null,
              key: "3|2026-07-01T00:00:00Z|0|0",
              listing: testListingWithCount({
                id: 3,
                listingType: "daily",
                name: "Moved daily",
              }),
              listingId: 3,
              quantity: 1,
              reviewed: {
                endAt: "2026-07-03T00:00:00.000Z",
                id: 9,
                quantity: 1,
                startAt: "2026-07-01T00:00:00Z",
              },
            }),
          ],
          { hasDailyListings: true, mode: "edit" },
        ),
      }),
    );

    expect(html.match(/class="attendee-line"/g)).toHaveLength(3);
    assert(!html.includes("attendee-line-empty"));
    assert(!html.includes("attendee-line-package-blank"));
    assert(!html.includes("package-paths-toggle"));
    assertStringIncludes(
      html,
      `<div class="muted small">${formatDateRangeLabel("2026-07-01T00:00:00Z", "2026-07-03T00:00:00.000Z")}</div>`,
    );
  });
});
