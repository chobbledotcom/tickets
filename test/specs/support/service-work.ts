/**
 * The service work an organiser has coming up: what the Servicing page lists
 * and what their dashboard carries a short version of.
 */

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { SERVICING_PATH } from "#test/blackbox/servicing/cost-forms.ts";
import {
  ORGANISER,
  openAdminPage,
  tableRowContaining,
} from "#test/specs/support/browser.ts";
import { copyFrom } from "#test/specs/support/copy.ts";
import { keepsAnswerAs, type TicketsWorld } from "#test/specs/support/world.ts";
import { createDailyTestListing } from "#test-utils/db-helpers/listings.ts";
import { createTestServicingEvent } from "#test-utils/servicing.ts";
import { enableFeature } from "#test-utils/settings.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

export const EVENT_ADDRESS = /^\/admin\/servicing\/([1-9]\d*)$/;

/** How each service event's own row is marked, which is what makes counting
 * the rows possible at all. */
const EVENT_ROW = 'class="servicing-event"';

/** What the site says about service work. */
export const servicingCopy = copyFrom("servicing");

/** What the dashboard says about the work coming up. */
export const dashboardCopy = copyFrom("dashboard");

/** One listing places can be held on. Daily, because service work is held for
 * a day rather than sold as a single fixed thing. */
const roomCalled = (name: string) =>
  createDailyTestListing({ maxAttendees: 10, name });

/** Places held on one or more listings on one day, under one name. The id is
 * kept under that name so a later step can ask whether the page offers a way
 * into it. */
export const holdPlaces = async (
  world: TicketsWorld,
  name: string,
  date: string,
  held: readonly { places: number; room: string }[],
  durationDays = 1,
): Promise<void> => {
  // One room at a time. Each is made through the admin form, which signs in,
  // and two sign-ins at once collide on the session token.
  const bookings = [];
  for (const { places, room } of held) {
    const listing = await roomCalled(room);
    bookings.push({
      date,
      durationDays,
      listingId: listing.id,
      quantity: places,
    });
  }
  const { id } = await createTestServicingEvent({ bookings, name });
  world.things.remember("record", name, id);
};

/** The address the page uses for one service event, looked up by the name the
 * story called it. */
export const wayInto = (world: TicketsWorld, name: string): string =>
  `${SERVICING_PATH}/${world.things.require("record", name)}`;

/** An error page or a redirect cannot prove that a hold or a link is absent. */
export const servicePage = async (world: TicketsWorld, path: string) => {
  const browser = await openAdminPage(world, path);
  expect(browser.answered).toBe(200);
  expect(browser.currentUrl).toBe(path.split("?")[0]);
  return browser;
};

export const expectServiceLinks = (
  browser: TestBrowser,
  path: string,
  count: number,
) => {
  const links = browser.links.filter(
    ({ href }) => href.split(/[?#]/, 1)[0] === path,
  );
  expect(links).toHaveLength(count);
};

const readsServicePage = (path: string) =>
  keepsAnswerAs(ORGANISER, async (world) => {
    const browser = await servicePage(world, path);
    return browser.currentHtml;
  });

export const organiserOpensServicing = keepsAnswerAs(
  ORGANISER,
  async (world) => {
    await enableFeature("servicing");
    const browser = await servicePage(world, SERVICING_PATH);
    return browser.currentHtml;
  },
);

export const organiserOpensDashboard = readsServicePage("/admin/");

/** Just the dashboard block about work still to come. The rest of the page
 * names every listing, and a listing held for a service event is often named
 * after it, so a name found anywhere on the page proves nothing about what is
 * coming up. */
export const workComingUpOn = async (page: string): Promise<string> => {
  const heading = await dashboardCopy(
    "admin.dashboard.upcoming_service_events",
  );
  const start = page.indexOf(heading);
  assert(start >= 0, "The dashboard shows no work coming up");
  const end = page.indexOf("</details>", start);
  assert(end >= 0, "The work coming up never closes");
  return page.slice(start, end);
};

/** A date or a number from another event must not count for this one. */
export const rowFor = (world: TicketsWorld, page: string, name: string) =>
  tableRowContaining(page, `href="${wayInto(world, name)}"`, name);

/** How many service events the page lists, counted by the mark each row
 * carries rather than by any one name appearing. */
export const eventsListedOn = (page: string): number =>
  page.split(EVENT_ROW).length - 1;
