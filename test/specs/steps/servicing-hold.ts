import { expect } from "@std/expect";
import { getListingRemainingForRange } from "#db/attendees/capacity/remaining.ts";
import { leaveEvidencePage } from "#scripts/specs/evidence/pages.ts";
import {
  SERVICING_NEW_PATH,
  SERVICING_PATH,
} from "#test/blackbox/servicing/cost-forms.ts";
import {
  makesRecordThroughForm,
  openAsNewcomer,
  scenarioBrowser,
  submitRenderedAdminForm,
} from "#test/specs/support/browser.ts";
import {
  boxOffered,
  rowsOnList,
} from "#test/specs/support/form-controls/reading.ts";
import { fillSelectedAndSend } from "#test/specs/support/form-controls.ts";
import { putsOnSale } from "#test/specs/support/listings.ts";
import {
  EVENT_ADDRESS,
  expectServiceLinks,
  servicePage,
  servicingCopy,
  workComingUpOn,
} from "#test/specs/support/service-work.ts";
import {
  requiredWorldValue,
  step,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";
import type { TestListingOverrides } from "#test-utils/factories.ts";
import { enableFeature, enablePublicSite } from "#test-utils/settings.ts";
import { findAllLinks, pageText } from "#test-utils/test-browser/parsing.ts";
import {
  eventPath,
  firstTabForm,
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

const fileEvent = makesRecordThroughForm({
  button: "Create service event",
  filedAt: EVENT_ADDRESS,
  formPath: SERVICING_NEW_PATH,
});

const createEvent = async (
  world: TicketsWorld,
  name: string,
  fields: Record<string, string>,
) => {
  await enableFeature("servicing");
  await fileEvent(world, name, { name, ...fields });
  expect(scenarioBrowser(world).answered).toBe(200);
  // single-assignment-ignore: Each tab follows this scenario's event.
  world.servicingEventId = world.things.require("record", name);
};

const quantity = (world: TicketsWorld) => `quantity${heldListingId(world)}`;

const expectFreePlaces = async (
  world: TicketsWorld,
  date: string,
  places: number,
) => {
  const id = heldListingId(world);
  expect(await getListingRemainingForRange(id, date)).toBe(places);
};

const setUpRoom = async (
  world: TicketsWorld,
  room: string,
  options: TestListingOverrides,
) => {
  const listing = await putsOnSale(world, room, options);
  // single-assignment-ignore: The scenario tracks one room across tabs.
  world.holdListingId = listing.id;
};

const scheduleOnRoom = async (
  world: TicketsWorld,
  name: string,
  room: string,
  options: TestListingOverrides,
) => {
  await setUpRoom(world, room, options);
  await createEvent(world, name, {
    [quantity(world)]: "1",
    startDate: "2099-07-01",
  });
};

Given(
  "the organiser schedules Boiler Service for 1 July 2099 on standard listing Room A",
  step((world) =>
    scheduleOnRoom(world, BOILER_SERVICE, ROOM_A, { maxAttendees: 5 }),
  ),
);

Given(
  "an organiser has created a Boiler Service hold on Room A",
  step((world) =>
    scheduleOnRoom(world, BOILER_SERVICE, ROOM_A, {
      listingType: "daily",
      maxAttendees: 1,
    }),
  ),
);

Given(
  "Ceramics Studio Sessions is available for service work",
  step(async (world) => {
    await enablePublicSite();
    await setUpRoom(world, STUDIO_LISTING, {
      bookableDays: ["Monday", "Tuesday"],
      durationDays: 1,
      listingType: "daily",
      location: "Kiln Yard Studios",
      maxAttendees: 16,
      maximumDaysAfter: 50_000,
      maxQuantity: 8,
      minimumDaysBefore: 0,
      unitPrice: 2_800,
    });
  }),
);

When(
  "the organiser creates a two-day Studio floor treatment hold for four places",
  step(async (world) => {
    await createEvent(world, STUDIO_HOLD, {
      dayCount: "2",
      [quantity(world)]: "4",
      startDate: STUDIO_HOLD_DATE,
    });
    leaveEvidencePage(world, ["servicing-studio-floor-hold"], eventPath(world));
  }),
);

Given(
  "an organiser has created an Annual Inspection hold on Annual Room",
  step((world) =>
    scheduleOnRoom(world, ANNUAL_INSPECTION, ANNUAL_ROOM, {
      listingType: "daily",
      maxAttendees: 10,
      maximumDaysAfter: 1000,
      maxQuantity: 5,
    }),
  ),
);

When(
  "the organiser duplicates the service event",
  step(async (world) => {
    const browser = await submitRenderedAdminForm(
      world,
      eventPath(world),
      "Duplicate",
    );
    expect(browser.answered).toBe(200);
    expect(browser.currentUrl).toMatch(EVENT_ADDRESS);
    expect(browser.currentUrl).not.toBe(eventPath(world));
  }),
);

When(
  "the organiser deletes the service event",
  async function (this: TicketsWorld): Promise<void> {
    const browser = await submitRenderedAdminForm(
      this,
      eventPath(this),
      "Delete service event",
    );
    expect(browser.answered).toBe(200);
    expect(browser.pageText).toContain(
      await servicingCopy("servicing.success.deleted"),
    );
    expect(await browser.statusOf(eventPath(this))).toBe(404);
  },
);

Given(
  "the organiser creates a Van MOT service event with no listing",
  step((world) =>
    createEvent(world, "Van MOT", { startDate: STUDIO_HOLD_DATE }),
  ),
);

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

const inspectionRows = async (world: TicketsWorld) => {
  const { page } = await openSecondTab(world, SERVICING_PATH);
  const rows = rowsOnList(page, EVENT_ADDRESS);
  return (path: string) => {
    const row = rows.find(({ wayIn }) => wayIn === path);
    return pageText(requiredWorldValue(row, ANNUAL_INSPECTION).element);
  };
};

Then(
  "the two places stay held and the organiser must choose whether to replace the saved event",
  step(async (world) => {
    const browser = scenarioBrowser(world);
    expect(browser.answered).toBe(409);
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
    const row = await inspectionRows(world);
    expect(row(eventPath(world))).toMatch(/Annual Room 2$/);
  }),
);

When(
  "the organiser confirms that the draft replaces the saved event",
  step(async (world) => {
    const browser = scenarioBrowser(world);
    const selected = firstTabForm(world, SAVE);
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
    const row = await inspectionRows(world);
    expect(row(eventPath(world))).toContain("No places held 0");
  }),
);

const dashboardHolds = async (world: TicketsWorld, name: string) => {
  const dashboard = await servicePage(world, "/admin/");
  const upcoming = await workComingUpOn(dashboard.currentHtml);
  return findAllLinks(upcoming)
    .filter(({ text }) => text === name)
    .map(({ href }) => href);
};

Then(
  "the admin dashboard shows the Studio floor treatment hold",
  step(async (world) => {
    const holds = await dashboardHolds(world, STUDIO_HOLD);
    expect(holds).toEqual([eventPath(world)]);
  }),
);

Then(
  "the studio has twelve of its sixteen places free on both days",
  step(async (world) => {
    await expectFreePlaces(world, "2099-07-06", 12);
    await expectFreePlaces(world, "2099-07-07", 12);
    await expectFreePlaces(world, "2099-07-08", 16);
  }),
);

Then(
  "the dashboard shows two Annual Inspection holds for one place each on Annual Room on 1 July 2099",
  step(async (world) => {
    const copy = scenarioBrowser(world).currentUrl;
    const holds = await dashboardHolds(world, ANNUAL_INSPECTION);
    expect(holds).toHaveLength(2);
    expect(holds).toContain(eventPath(world));
    expect(holds).toContain(copy);
    const row = await inspectionRows(world);
    for (const path of holds) {
      expect(row(path)).toBe(
        "Annual Inspection Wednesday 1 July 2099 Annual Room 1",
      );
    }
    await expectFreePlaces(world, "2099-07-01", 8);
    await expectFreePlaces(world, "2099-07-02", 10);
  }),
);

Then("the public site does not show Studio floor treatment", async () => {
  const visitor = await openAsNewcomer("/");
  expect(visitor.answered).toBe(200);
  expect(visitor.currentUrl).toBe("/");
  expect(visitor.links.map(({ href }) => href)).toContain("/listings");
  expect(visitor.currentHtml).not.toContain(STUDIO_HOLD);
  expect(await visitor.visit(`/listings?date=${STUDIO_HOLD_DATE}`)).toBe(200);
  expect(visitor.pageText).toContain(STUDIO_LISTING);
  expect(visitor.currentHtml).not.toContain(STUDIO_HOLD);
});

Then(
  "the admin dashboard no longer shows Boiler Service",
  step(async (world) => {
    const dashboard = await servicePage(world, "/admin/");
    expect(dashboard.pageText).toContain(ROOM_A);
    expect(dashboard.currentHtml).not.toContain(BOILER_SERVICE);
    expectServiceLinks(dashboard, eventPath(world), 0);
  }),
);

Then(
  "the held listing has its full capacity restored",
  step((world) => expectFreePlaces(world, "2099-07-01", 1)),
);
