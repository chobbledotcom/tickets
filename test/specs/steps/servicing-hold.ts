import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import {
  scenarioBrowser,
  submitRenderedAdminForm,
} from "#test/specs/support/browser.ts";
import {
  boxOffered,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import { fillSelectedAndSend } from "#test/specs/support/form-controls.ts";
import {
  listingIdNamed,
  rememberListing,
} from "#test/specs/support/listings.ts";
import { servicingCopy } from "#test/specs/support/service-work.ts";
import {
  requiredWorldValue,
  step,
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
import { pageText } from "#test-utils/test-browser/parsing.ts";
import {
  eventPath,
  heldListingId,
  openSecondTab,
  sendFirstTab,
} from "./servicing-tabs.ts";

const ROOM_A = "Room A";
const ANNUAL_ROOM = "Annual Room";
const BOILER_SERVICE = "Boiler Service";
const ANNUAL_INSPECTION = "Annual Inspection";
const STUDIO_LISTING = "Ceramics Studio Sessions";
const STUDIO_HOLD = "Studio floor treatment";
const STUDIO_HOLD_DATE = "2099-07-06";
const SAVE = "Save service event";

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
  "the organiser schedules Boiler Service for 1 July 2099 on standard listing Room A",
  step(async (world) => {
    const room = await createTestListing({ maxAttendees: 5, name: ROOM_A });
    const browser = await submitRenderedAdminForm(
      world,
      "/admin/servicing/new",
      "Create service event",
      {
        name: BOILER_SERVICE,
        startDate: "2099-07-01",
        [`quantity${room.id}`]: "1",
      },
    );
    const id = requiredWorldValue(
      browser.currentUrl.match(/^\/admin\/servicing\/(\d+)$/)?.[1],
      "new event id",
    );
    rememberServicingEvent(world, Number(id));
    // single-assignment-ignore: Cucumber retains the chosen listing.
    world.holdListingId = room.id;
  }),
);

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
    await submitRenderedAdminForm(this, eventPath(this), "Duplicate");
  },
);

When(
  "the organiser deletes the service event",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await submitRenderedAdminForm(
      this,
      eventPath(this),
      "Delete service event",
    );
    expect(browser.pageText).toContain(
      await servicingCopy("servicing.success.deleted"),
    );
  },
);

Given(
  "the organiser creates a Van MOT service event with no listing",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await submitRenderedAdminForm(
      this,
      "/admin/servicing/new",
      "Create service event",
      {
        name: "Van MOT",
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

const quantity = (world: TicketsWorld) => `quantity${heldListingId(world)}`;

When(
  "the organiser releases the Room A hold",
  step(async (world) => {
    const browser = await submitRenderedAdminForm(
      world,
      eventPath(world),
      SAVE,
      {
        [quantity(world)]: "0",
      },
    );
    expect(browser.pageText).toContain(
      await servicingCopy("servicing.success.updated", {
        name: BOILER_SERVICE,
      }),
    );
  }),
);

Given(
  "the organiser increases the hold to two places in a second tab",
  step(async (world) => {
    const browser = await openSecondTab(world);
    await fillSelectedAndSend(browser, browser.selectForm(SAVE), {
      [quantity(world)]: "2",
    });
    expect(browser.pageText).toContain(
      await servicingCopy("servicing.success.updated", {
        name: ANNUAL_INSPECTION,
      }),
    );
  }),
);

When(
  "the organiser tries to release the hold in the first tab",
  step((world) => sendFirstTab(world, SAVE, { [quantity(world)]: "0" })),
);

const annualInspectionRow = async (world: TicketsWorld) => {
  const page = await renderAdminPage("/admin/servicing");
  const rows = rowsOnList(page, /^\/admin\/servicing\/(\d+)$/);
  const row = rows.find(({ wayIn }) => wayIn === eventPath(world));
  return pageText(requiredWorldValue(row, ANNUAL_INSPECTION).element);
};

Then(
  "the two places stay held and the organiser must choose whether to replace the saved event",
  step(async (world) => {
    const browser = scenarioBrowser(world);
    expectIncludesAll(browser.pageText, [
      await servicingCopy("servicing.error.event_changed"),
      "Saved holds right now: Annual Room (2)",
      await servicingCopy("servicing.action.replace_saved"),
    ]);
    const { form } = browser.selectForm(SAVE);
    expect(boxOffered(form, "servicingRevision")).toMatchObject({
      insisted: true,
      ticked: false,
    });
    const discard = await servicingCopy("servicing.action.reload_saved");
    expect(browser.findLink(discard)).toBe(eventPath(world));
    expect(await annualInspectionRow(world)).toMatch(/Annual Room 2$/);
  }),
);

When(
  "the organiser confirms that the draft replaces the saved event",
  step(async (world) => {
    const browser = scenarioBrowser(world);
    const selected = browser.selectForm(SAVE);
    const box = boxOffered(selected.form, "servicingRevision");
    await fillSelectedAndSend(
      browser,
      selected,
      {},
      { [box.field]: [box.value] },
    );
    expect(browser.pageText).toContain(
      await servicingCopy("servicing.success.updated", {
        name: ANNUAL_INSPECTION,
      }),
    );
  }),
);

Then(
  "Annual Inspection holds no places",
  step(async (world) => {
    expect(await annualInspectionRow(world)).toContain("No places held 0");
  }),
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
  "the held listing has its full capacity restored",
  step(async (world) => {
    const id = heldListingId(world);
    expect(await getListingRemainingForRange(id, "2099-07-01")).toBe(1);
  }),
);
