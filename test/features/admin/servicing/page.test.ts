import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { listingsForServicingEdit } from "#routes/admin/servicing/draft.ts";
import {
  renderServicingList,
  renderServicingPage,
} from "#routes/admin/servicing/page.tsx";
import { formatCurrency } from "#shared/currency.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { FormParams } from "#shared/form-data.ts";
import { setSavedFormData } from "#shared/forms/saved-data.ts";
import { servicingEventDateLabel } from "#templates/admin/servicing-events.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { testListingWithCount } from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import {
  createServicingEvent,
  recordServiceCost,
  renderAdminPage,
  updateServicingEvent,
} from "#test-utils/servicing.ts";
import { enableFeature, withSetting } from "#test-utils/settings.ts";

const testSession = (adminLevel: "owner" | "editor" = "owner") => ({
  adminLevel,
  token: "test-token",
  userId: 1,
  wrappedDataKey: null,
});

describeWithEnv("servicing cost page", { db: true }, () => {
  it("keeps an inactive former hold's name and exact owner Money link", async () => {
    const listing = await createTestListing({
      maxAttendees: 10,
      name: "Old boiler room",
    });
    const remaining = await createTestListing({
      maxAttendees: 10,
      name: "Main hall",
    });
    const event = await createServicingEvent({
      bookings: [
        { listingId: listing.id, quantity: 1 },
        { listingId: remaining.id, quantity: 1 },
      ],
      name: "Annual service",
    });
    await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: "Boiler part",
      occurredAt: "2026-07-01T00:00:00.000Z",
      servicingId: event.id,
    });
    await updateServicingEvent(event.id, {
      bookings: [{ listingId: remaining.id, quantity: 1 }],
      name: event.name,
    });
    await deactivateTestListing(listing.id);

    const withoutMoney = await renderAdminPage(`/admin/servicing/${event.id}`);
    expectIncludesAll(withoutMoney, [
      listing.name,
      "Boiler part",
      formatCurrency(9000),
      "Save amount",
    ]);
    expect(withoutMoney).not.toContain("/admin/ledger");

    await enableFeature("money");
    const body = await renderAdminPage(`/admin/servicing/${event.id}`);

    expectIncludesAll(body, [
      listing.name,
      `href="/admin/ledger?listing=${listing.id}">${listing.name}</a>`,
      // An event page lives within the Servicing section: the section's own
      // link lights up, and its "Add" sub-item does not.
      '<a class="active" href="/admin/servicing">',
    ]);
    assert(!body.includes('<a class="active" href="/admin/servicing/new">'));

    // The list page is the section's landing route, so it lights up too.
    const listPage = await renderAdminPage("/admin/servicing");
    assertStringIncludes(
      listPage,
      '<a class="active" href="/admin/servicing">',
    );

    // The new-event page is the "Add" sub-item's own route.
    const newPage = await renderAdminPage("/admin/servicing/new");
    assertStringIncludes(
      newPage,
      '<a class="active" href="/admin/servicing/new">',
    );
  });

  it("shows Other business cost in cost controls when no listing is held", () => {
    const body = renderServicingPage({
      event: {
        bookings: [],
        date: "2026-07-01",
        id: 1,
        listingTypes: new Map(),
        name: "Finished service",
        ticketToken: "test-token",
      },
      listings: [],
      session: testSession(),
    });

    expectIncludesAll(body, [
      'name="targetListingId"',
      'value="business_cost"',
      "Other business cost",
      "Record service event cost",
      'value="2026-07-01"',
    ]);
  });

  it("keeps only held inactive listings", () => {
    const active = testListingWithCount({
      id: 1,
      name: "Main hall",
    });
    const unheldInactive = testListingWithCount({
      active: false,
      id: 2,
      name: "Storage room",
    });
    const heldInactive = testListingWithCount({
      active: false,
      id: 3,
      name: "Old boiler room",
    });

    const result = listingsForServicingEdit(
      [active, unheldInactive, heldInactive],
      {
        bookings: [
          { listingId: 1, quantity: 1 },
          { listingId: 3, quantity: 1 },
        ],
        date: null,
        id: 7,
        listingTypes: new Map([
          [1, "standard"],
          [3, "standard"],
        ]),
        name: "Service",
        ticketToken: "tok",
      },
    );

    expect(result.map((listing) => listing.id)).toEqual([1, 3]);
  });

  it("renders the new event page with the create form", () => {
    const listings = [testListingWithCount({ id: 3, name: "Main hall" })];
    const body = renderServicingPage({
      event: null,
      listings,
      session: testSession(),
    });

    expectIncludesAll(body, [
      "<h1>New service event</h1>",
      'action="/admin/servicing/new"',
      'id="servicing-form"',
      "<legend>Service event details</legend>",
      "<legend>Listings</legend>",
      "Create service event",
      '<input autocomplete="off" maxlength="250" name="name" required type="text">',
      '<input name="startDate" type="date">',
      '<input max="90" min="1" name="dayCount" type="number" value="1">',
      '<use href="/icons.svg#plus">',
      'aria-label="Places held for Main hall"',
      'min="0" name="quantity3" type="number" value="0"',
    ]);
    // No stored event yet, so none of the event-only sections render.
    assert(!body.includes('class="warning"'));
    assert(!body.includes("Annual service"));
  });

  it("renders an event page with every editing section", () => {
    const body = renderServicingPage({
      costListingNames: new Map([[3, "Main hall"]]),
      costs: [
        {
          amount: 9000,
          date: "2026-07-01T00:00:00.000Z",
          id: 44,
          listingId: 3,
          memo: "Boiler part",
          revision: 44,
        },
      ],
      event: {
        bookings: [
          {
            date: "2026-07-01",
            durationDays: 2,
            listingId: 3,
            quantity: 2,
          },
        ],
        date: "2026-07-01",
        id: 7,
        listingTypes: new Map([[3, "standard"]]),
        name: "Annual service",
        ticketToken: "tok",
      },
      listings: [
        testListingWithCount({ id: 3, name: "Main hall" }),
        testListingWithCount({
          active: false,
          id: 4,
          listingType: "daily",
          name: "Storage room",
        }),
      ],
      session: testSession(),
    });

    expectIncludesAll(body, [
      "<h1>Annual service</h1>",
      'action="/admin/servicing/7"',
      'name="name" required type="text" value="Annual service"',
      'name="startDate" type="date" value="2026-07-01"',
      '<use href="/icons.svg#save">',
      "<td>Main hall</td>",
      '<td>Storage room <span class="muted">(Daily — needs a start date)</span><em> (inactive)</em></td>',
      'aria-label="Places held for Main hall"',
      'min="0" name="quantity3" type="number" value="2"',
      "Save service event",
      'name="servicingFormKind" type="hidden" value="correction"',
      'aria-label="Amount for Main hall (Boiler part), cost 44"',
      "Save amount",
      "<details><summary>Reverse cost",
      `Warning: This sets the cost of ${formatCurrency(9000)} for Main hall to zero. You cannot undo this. Close this section to cancel.`,
      'action="/admin/servicing/7/cost/44/reverse"',
      "Confirm reversal",
      "Choose where this cost belongs",
    ]);
    assert(!body.includes("Create service event"));
    expectIncludesAll(body, [
      'action="/admin/servicing/7/duplicate"',
      'action="/admin/servicing/7/delete"',
      "Record service event cost",
      'name="costIdempotencyKey" type="hidden"',
      'name="amount"',
      'name="memo"',
      'name="targetListingId"',
      "Service event costs",
      "Boiler part",
    ]);
  });

  it("switches mixed-timings copy when a restored draft already diverges from saved dates", async () => {
    const listings = [
      testListingWithCount({ id: 3, listingType: "daily", name: "Hall" }),
      testListingWithCount({ id: 4, listingType: "daily", name: "Studio" }),
    ];
    const event = {
      bookings: [
        { date: "2026-07-01", durationDays: 1, listingId: 3, quantity: 2 },
        { date: "2026-07-02", durationDays: 1, listingId: 4, quantity: 1 },
      ],
      date: "2026-07-01",
      id: 7,
      listingTypes: new Map([
        [3, "daily"],
        [4, "daily"],
      ] as const),
      name: "Annual service",
      ticketToken: "tok",
    };
    const unchanged = renderServicingPage({
      event,
      listings,
      session: testSession(),
    });
    expectIncludesAll(unchanged, [
      "Leave Start date and Days unchanged to keep each hold's dates.",
      "Hall (2) · Wednesday 1 July 2026, Studio (1) · Thursday 2 July 2026.",
    ]);
    const diverged = await withRequestContext(() => {
      setSavedFormData(
        new FormParams({
          dayCount: "3",
          name: "Annual service",
          quantity3: "2",
          quantity4: "1",
          servicingFormKind: "event",
          startDate: "2026-07-01",
        }),
      );
      return renderServicingPage({ event, listings, session: testSession() });
    });
    expectIncludesAll(diverged, [
      "Saving these dates will apply them to all daily holds.",
      "Days: 3 (1–3 July 2026).",
    ]);
    assert(!diverged.includes("Leave Start date and Days unchanged"));
  });

  const renderCostsPage = (adminLevel: "owner" | "editor"): string =>
    renderServicingPage({
      costListingNames: new Map([[3, "Main hall"]]),
      costs: [
        {
          amount: 9000,
          date: "2026-06-30T23:00:00.000Z",
          id: 44,
          listingId: 3,
          memo: "Boiler part",
          revision: 44,
        },
        {
          amount: 250,
          date: "2026-07-02T00:00:00.000Z",
          id: 45,
          listingId: 99,
          memo: "Spare keys",
          revision: 45,
        },
      ],
      event: {
        bookings: [{ listingId: 3, quantity: 1 }],
        date: null,
        id: 7,
        listingTypes: new Map([[3, "standard"]]),
        name: "Annual service",
        ticketToken: "tok",
      },
      listings: [testListingWithCount({ id: 3, name: "Main hall" })],
      session: testSession(adminLevel),
    });

  it("renders the costs table with its date, note, and money links", async () => {
    await enableFeature("money");
    const ownerBody = await withSetting(
      { timezone: "Europe/London" },
      async () => renderCostsPage("owner"),
    );

    expectIncludesAll(ownerBody, [
      'href="/admin/ledger?listing=3">Main hall</a>',
      'href="/admin/ledger/cost/99">Deleted listing</a>',
      'aria-label="Amount for Deleted listing (Spare keys), cost 45"',
      `<td>${formatDateLabel("2026-07-01")}</td>`,
      `<td>${formatDateLabel("2026-07-02")}</td>`,
      `<td class="col-amount">${formatCurrency(9000)}</td>`,
      `<td class="col-amount">${formatCurrency(250)}</td>`,
      'id="servicing-costs"',
      "<legend>Money out</legend>",
      'class="danger"',
    ]);
    // One amount input in the record-cost form, one in each cost row editor.
    expect(ownerBody.match(/name="amount"/g)).toHaveLength(3);
  });

  it("keeps the cost table's money link owner-only", async () => {
    await enableFeature("money");
    const editorBody = renderCostsPage("editor");

    // The editor still sees the listing name, but the owner-only money link
    // stays off their table.
    assertStringIncludes(editorBody, "Main hall");
    assert(!editorBody.includes("/admin/ledger?listing="));
    assert(!editorBody.includes("/admin/ledger/cost/99"));
  });

  it("renders the servicing list's rows and empty state", () => {
    const list = renderServicingList(
      testSession(),
      [
        {
          bookings: [
            { listingId: 3, quantity: 2 },
            { listingId: 4, quantity: 1 },
          ],
          date: "2026-07-01",
          id: 7,
          name: "Annual service",
          totalQuantity: 3,
        },
        {
          bookings: [],
          date: null,
          id: 8,
          name: "Van MOT",
          totalQuantity: 0,
        },
      ],
      [
        testListingWithCount({ id: 3, name: "Main hall" }),
        testListingWithCount({ id: 4, name: "Storage room" }),
      ],
    );

    expectIncludesAll(list, [
      '<tr class="servicing-event" data-servicing="true">',
      "Annual service",
      'href="/admin/servicing/7"',
      `<td>${servicingEventDateLabel("2026-07-01")}</td>`,
      "<td>Main hall, Storage room</td>",
      "Van MOT",
      'href="/admin/servicing/8"',
      "<td>No places held</td>",
      "<th>Name</th><th>Date</th><th>Listings</th><th>Quantity</th>",
      "<td>3</td>",
      'href="/admin/guide#servicing"',
      "Servicing guide",
    ]);

    const emptyList = renderServicingList(testSession(), [], []);
    assertStringIncludes(emptyList, "No service events yet.");
  });
});
