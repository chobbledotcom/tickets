import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import { submitRenderedAdminForm } from "#test/specs/support/browser.ts";
import {
  listingIdNamed,
  rememberListing,
} from "#test/specs/support/listings.ts";
import {
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createServicingEvent,
  renderAdminPage,
} from "#test-utils/servicing.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

const ROOM_A = "Room A";
const ANNUAL_ROOM = "Annual Room";
const BOILER_SERVICE = "Boiler Service";
const ANNUAL_INSPECTION = "Annual Inspection";
const STUDIO_LISTING = "Ceramics Studio Sessions";
const STUDIO_HOLD = "Studio floor treatment";
const STUDIO_HOLD_DATE = "2099-07-06";
const VAN_MOT = "Van MOT";

const rememberServicingEvent = (world: TicketsWorld, eventId: number): void => {
  // single-assignment-ignore: Cucumber World holds scenario state
  world.servicingEventId = eventId;
};

const createHoldViaProduction = async (
  world: TicketsWorld,
  listingName: string,
  holdName: string,
  listingOverrides: Record<string, string | number> = {},
): Promise<{ eventId: number; listingId: number }> => {
  const listing = await createTestListing({
    durationDays: 1,
    listingType: "daily",
    maxAttendees: 5,
    maximumDaysAfter: 365,
    maxQuantity: 5,
    name: listingName,
    ...listingOverrides,
  });
  const event = await createServicingEvent({
    bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 1 }],
    name: holdName,
  });
  rememberServicingEvent(world, event.id);
  world.holdListingId = listing.id;
  return { eventId: event.id, listingId: listing.id };
};

Given(
  "an organiser has created a Boiler Service hold on Room A",
  async function (this: TicketsWorld): Promise<void> {
    await createHoldViaProduction(this, ROOM_A, BOILER_SERVICE, {
      maxAttendees: 1,
    });
  },
);

Given(
  "Ceramics Studio Sessions is available for service work",
  async function (this: TicketsWorld): Promise<void> {
    const listing = await createTestListing({
      bookableDays: ["Monday", "Tuesday"],
      durationDays: 1,
      listingType: "daily",
      location: "Kiln Yard Studios",
      maxAttendees: 16,
      maximumDaysAfter: 50_000,
      maxQuantity: 8,
      minimumDaysBefore: 0,
      name: STUDIO_LISTING,
      unitPrice: 2_800,
    });
    this.holdListingId = listing.id;
    rememberListing(this, STUDIO_LISTING, listing);
  },
);

When(
  "the organiser creates a two-day Studio floor treatment hold for four places",
  async function (this: TicketsWorld): Promise<void> {
    const listingId = requiredWorldValue(
      listingIdNamed(this, STUDIO_LISTING),
      "studio listing id",
    );
    const browser = await submitRenderedAdminForm(
      this,
      "/admin/servicing/new",
      "Create Service Event",
      {
        dayCount: "2",
        name: STUDIO_HOLD,
        [`quantity${listingId}`]: "4",
        startDate: STUDIO_HOLD_DATE,
      },
    );
    const match = browser.currentUrl.match(/^\/admin\/servicing\/(\d+)$/);
    if (!match) {
      throw new Error("Creating the service hold did not open its edit page");
    }
    const eventId = Number(requiredWorldValue(match[1], "service event id"));
    rememberServicingEvent(this, eventId);
    leaveEvidencePage(
      this,
      ["servicing-studio-floor-hold"],
      `/admin/servicing/${eventId}`,
    );
  },
);

Given(
  "an organiser has created an Annual Inspection hold on Annual Room",
  async function (this: TicketsWorld): Promise<void> {
    await createHoldViaProduction(this, ANNUAL_ROOM, ANNUAL_INSPECTION, {
      maxAttendees: 10,
      maximumDaysAfter: 1000,
    });
  },
);

When(
  "the organiser duplicates the service event",
  async function (this: TicketsWorld): Promise<void> {
    const id = requiredWorldValue(this.servicingEventId, "service event id");
    await submitRenderedAdminForm(this, `/admin/servicing/${id}`, "Duplicate");
  },
);

When(
  "the organiser deletes the service event",
  async function (this: TicketsWorld): Promise<void> {
    const id = requiredWorldValue(this.servicingEventId, "service event id");
    await submitRenderedAdminForm(
      this,
      `/admin/servicing/${id}`,
      "Delete Service Event",
    );
  },
);

When(
  "the organiser records a cost of 90.00 for Boiler Service",
  async function (this: TicketsWorld): Promise<void> {
    const id = requiredWorldValue(this.servicingEventId, "service event id");
    const listingId = requiredWorldValue(this.holdListingId, "hold listing id");
    const browser = await submitRenderedAdminForm(
      this,
      `/admin/servicing/${id}`,
      "Record service event cost",
      {
        amount: "90.00",
        memo: "Boiler part",
        targetListingId: String(listingId),
      },
    );
    expect(browser.currentUrl).toBe(`/admin/servicing/${id}`);
  },
);

When(
  "the organiser creates a Van MOT service event with no listing",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await submitRenderedAdminForm(
      this,
      "/admin/servicing/new",
      "Create service event",
      {
        name: VAN_MOT,
        startDate: STUDIO_HOLD_DATE,
      },
    );
    const match = browser.currentUrl.match(/^\/admin\/servicing\/(\d+)$/);
    if (!match) {
      throw new Error(
        "Creating the unlinked service event did not open its edit page",
      );
    }
    rememberServicingEvent(
      this,
      Number(requiredWorldValue(match[1], "service event id")),
    );
  },
);

When(
  "the organiser records an other business cost of 55.00 for Van MOT",
  async function (this: TicketsWorld): Promise<void> {
    const id = requiredWorldValue(this.servicingEventId, "service event id");
    const browser = await submitRenderedAdminForm(
      this,
      `/admin/servicing/${id}`,
      "Record service event cost",
      {
        amount: "55.00",
        memo: "MOT test fee",
        targetListingId: "business_cost",
      },
    );
    expect(browser.currentUrl).toBe(`/admin/servicing/${id}`);
  },
);

Then(
  "the admin dashboard shows the Studio floor treatment hold",
  async function (this: TicketsWorld): Promise<void> {
    const body = await renderAdminPage("/admin/");
    assertStringIncludes(body, STUDIO_HOLD);
  },
);

Then(
  "the admin dashboard shows two Annual Inspection holds",
  async function (this: TicketsWorld): Promise<void> {
    const body = await renderAdminPage("/admin/");
    const count = (body.match(/Annual Inspection/g) ?? []).length;
    expect(count).toBeGreaterThanOrEqual(2);
  },
);

Then(
  "the public site does not show Studio floor treatment",
  async function (this: TicketsWorld): Promise<void> {
    await enablePublicSite();
    const response = await awaitTestRequest("/");
    expect(response.status).toBe(200);
    assert(!(await response.text()).includes(STUDIO_HOLD));
  },
);

Then(
  "the admin dashboard no longer shows Boiler Service",
  async function (this: TicketsWorld): Promise<void> {
    const body = await renderAdminPage("/admin/");
    assert(!body.includes(BOILER_SERVICE));
  },
);

Then(
  "the service event page shows the recorded cost",
  async function (this: TicketsWorld): Promise<void> {
    const id = requiredWorldValue(this.servicingEventId, "service event id");
    const path = `/admin/servicing/${id}`;
    // The page carrying the cost this story just recorded, for a screenshot.
    leaveEvidencePage(this, ["maintenance-cost-on-a-room"], path);
    const body = await renderAdminPage(path);
    expectIncludesAll(body, [">£90<", "Boiler part"]);
  },
);

Then(
  "the held listing has its full capacity restored",
  async function (this: TicketsWorld): Promise<void> {
    const listingId = requiredWorldValue(this.holdListingId, "hold listing id");
    expect(await getListingRemainingForRange(listingId, "2099-07-01")).toBe(1);
  },
);

Then(
  "the service event page shows the other business cost",
  async function (this: TicketsWorld): Promise<void> {
    const id = requiredWorldValue(this.servicingEventId, "service event id");
    const body = await renderAdminPage(`/admin/servicing/${id}`);
    expectIncludesAll(body, ["Other business cost", ">£55<", "MOT test fee"]);
  },
);

Then(
  "the Money page shows Van MOT under Other business costs",
  async function (this: TicketsWorld): Promise<void> {
    const id = requiredWorldValue(this.servicingEventId, "service event id");
    const body = await renderAdminPage("/admin/ledger?scope=business_cost");
    expectIncludesAll(body, [
      "Other business costs",
      `href="/admin/servicing/${id}"`,
      VAN_MOT,
      "−£55",
    ]);
  },
);
