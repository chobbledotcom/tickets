/** Rendering of the listing roster's sections: the attendee list with its
 * email action, the failed-payments table, and the add-attendee form. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { rosterListSetup } from "#routes/admin/listings-view.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import {
  AddAttendeeSection,
  AttendeesSection,
  FailedPaymentsSection,
  filterAttendees,
} from "#templates/admin/listings/attendees.tsx";
import type { RosterListView } from "#templates/admin/listings/types.ts";
import { registerListingTemplateHooks } from "#test/ui/templates/admin/listings/helpers.ts";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { bookedLineRow } from "#test-utils/attendees/pair-bookings.ts";
import { testAttendee, testListingWithCount } from "#test-utils/factories.ts";

describe("filterAttendees", () => {
  registerListingTemplateHooks();

  const rows = [
    testAttendee({ checked_in: 1, id: 1 }),
    testAttendee({ checked_in: 0, id: 2 }),
    testAttendee({ checked_in: 0, id: 3, quantity: 0 }),
    testAttendee({ checked_in: 1, id: 4, quantity: 0 }),
    // A part booking: one of two admitted. It still owes a ticket, so the
    // door finds it under "out", not "in".
    testAttendee({ checked_in: 1, id: 5, quantity: 2 }),
  ];
  const ids = (filtered: ReturnType<typeof filterAttendees>) =>
    filtered.map((a) => a.id);

  it("all keeps every row, quantity or not", () => {
    expect(ids(filterAttendees(rows, "all"))).toEqual([1, 2, 3, 4, 5]);
  });

  it("in keeps only fully checked-in tickets", () => {
    expect(ids(filterAttendees(rows, "in"))).toEqual([1]);
  });

  it("out keeps tickets that still owe, including part bookings", () => {
    expect(ids(filterAttendees(rows, "out"))).toEqual([2, 5]);
  });
});

describe("AttendeesSection", () => {
  registerListingTemplateHooks();

  const listing = testListingWithCount({ id: 7, name: "Kayak Hire" });
  const list: RosterListView = {
    setup: rosterListSetup(listing, []),
    state: {
      checkin: "all",
      date: null,
      groupId: null,
      listingId: null,
      page: 0,
      sort: null,
      type: "all",
    },
  };
  const sectionHtml = (emailDayHref: string | undefined): string =>
    String(
      AttendeesSection({
        allowedDomain: "localhost",
        emailDayHref,
        list,
        phonePrefix: undefined,
        questionData: undefined,
        returnUrl: "/admin/listing/7/attendees",
        surface: surfaceCtx("owner", false),
        tableRows: [bookedLineRow(testAttendee(), listing)],
      }),
    );

  it("heads the section and omits the listing column it cannot need", () => {
    const html = sectionHtml(undefined);
    assertStringIncludes(html, '<h2 id="attendees">Customers</h2>');
    // The page is already one listing's roster, so no Listings column.
    assert(!html.includes("<th>Listings</th>"));
  });

  it("renders the email action only when the compose page would open", () => {
    assert(!sectionHtml(undefined).includes("Email this date's customers"));
    assertStringIncludes(
      sectionHtml("/admin/emails?mock"),
      '<a href="/admin/emails?mock">Email this date\'s customers</a>',
    );
  });
});

describe("FailedPaymentsSection", () => {
  registerListingTemplateHooks();

  const attendee = testAttendee({ id: 9, quantity: 2 });
  const html = String(
    FailedPaymentsSection({
      attendees: [attendee],
      canDelete: true,
      listingId: 7,
    }),
  );

  it("heads the section and counts the unresolved rows", () => {
    expectIncludesAll(html, [
      '<h2 id="failed-payments">Failed Payments</h2>',
      "<p>1 customer(s) with unresolved payments</p>",
    ]);
  });

  it("renders one delete row per attendee with its own columns", () => {
    expectIncludesAll(html, [
      "<th>Name</th>",
      '<th class="col-quantity">Qty</th>',
      "<th>Ordered</th>",
      "<td>John Doe</td>",
      '<td class="col-quantity">2</td>',
      `<td>${formatDatetimeShort(attendee.created)}</td>`,
    ]);
  });

  it("points each row's delete at that attendee's record", () => {
    expectIncludesAll(html, [
      'action="/admin/listing/7/attendee/9/delete-incomplete"',
      'class="inline"',
      'class="link-button danger"',
      "<button",
      ">Delete</button>",
    ]);
  });

  it("omits delete forms and the action column when deletion is disallowed", () => {
    const readOnlyHtml = String(
      FailedPaymentsSection({
        attendees: [attendee],
        canDelete: false,
        listingId: 7,
      }),
    );
    expectIncludesAll(readOnlyHtml, ["<td>John Doe</td>", "<th>Ordered</th>"]);
    assert(!readOnlyHtml.includes("delete-incomplete"));
    assert(!readOnlyHtml.includes("col-actions"));
    assert(!readOnlyHtml.includes(">Delete</button>"));
  });
});

describe("AddAttendeeSection", () => {
  registerListingTemplateHooks();

  it("warns about the child listing a public booking would need", () => {
    const html = String(
      AddAttendeeSection({
        childNames: ["Kayak Hire", "Wetsuit Hire"],
        listing: testListingWithCount({ id: 7, listingType: "daily" }),
      }),
    );
    expectIncludesAll(html, [
      '<h2 id="add-attendee">Add Customer</h2>',
      '<p class="notice">This listing requires a child listing (Kayak Hire, Wetsuit Hire) when ordered publicly.',
      'action="/admin/listing/7/attendee"',
      "<span>Add Customer</span>",
    ]);
  });

  it("warns about one child listing the same way", () => {
    const html = String(
      AddAttendeeSection({
        childNames: ["Kayak Hire"],
        listing: testListingWithCount({ listingType: "daily" }),
      }),
    );
    assertStringIncludes(
      html,
      "requires a child listing (Kayak Hire) when ordered publicly",
    );
  });

  it("shows no child warning without child listings", () => {
    const html = String(
      AddAttendeeSection({
        listing: testListingWithCount({ id: 7, listingType: "daily" }),
      }),
    );
    assert(!html.includes("child listing"));
    assert(!html.includes('class="notice"'));
  });

  it("offers the day count only on a customisable daily listing", () => {
    const customisable = testListingWithCount({
      customisableDays: true,
      dayPrices: { 1: 100, 2: 180 },
      durationDays: 2,
      listingType: "daily",
    });
    assertStringIncludes(
      String(AddAttendeeSection({ listing: customisable })),
      "Number of days",
    );
    // A daily listing without customisable days and a customisable
    // non-daily listing both stay without the day-count choice.
    assert(
      !String(
        AddAttendeeSection({
          listing: testListingWithCount({ listingType: "daily" }),
        }),
      ).includes("Number of days"),
    );
    assert(
      !String(
        AddAttendeeSection({
          listing: testListingWithCount({
            customisableDays: true,
            dayPrices: { 1: 100, 2: 180 },
            durationDays: 2,
          }),
        }),
      ).includes("Number of days"),
    );
  });
});
