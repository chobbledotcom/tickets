import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addDays } from "#shared/dates/index.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import {
  assignListing,
  CATEGORIES,
  topLevel,
} from "#test/blackbox/categories/support.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import {
  enablePublicOrder,
  expectState,
  fetchAvailability,
  orderDate,
  selectOrder,
} from "#test/features/public/order/helpers.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookUnits } from "#test-utils/db-helpers/attendees.ts";
import {
  assignTestAttributeOptions,
  createTestAttributeWithOptions,
} from "#test-utils/db-helpers/attributes.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  countVisits,
  expectWarmPage,
  visitPage,
} from "#test-utils/public/page-reads.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";
import { enableFeature } from "#test-utils/settings.ts";

describeWithEnv("order gallery reads", { db: true, triggers: true }, () => {
  enablePublicOrder();

  it("shows the menu and selected attributes in three calls", async () => {
    const listing = await createTestListing({ name: "Print" });
    const size = await createTestAttributeWithOptions("Size", ["Large"]);
    await assignTestAttributeOptions(listing.id, size.options);
    await expectWarmPage(
      "/order",
      3,
      'href="/listings"',
      "Print",
      "Size",
      "Large",
    );
  });

  it("keeps the same budget for one card and for several cards", async () => {
    await enableFeature("categories");
    const owner = await loggedIn();
    const category = await topLevel(owner, "Concerts");
    const addCard = async (name: string) => {
      const listing = await createTestListing({ name });
      await assignListing(owner, listing.id, category.id);
    };
    await addCard("Morning show");
    await assertPublicHtml("/");
    const checkCards = async (names: string[]) => {
      using visits = countVisits();
      await visits.check("/listings", 3, 3, names);
      await visits.check("/order", 3, 3, names);
      await visits.check(`/category/${category.slug}`, 3, 3, names);
    };
    await checkCards(["Morning show"]);
    await addCard("Afternoon show");
    await addCard("Evening show");
    await checkCards(["Morning show", "Afternoon show", "Evening show"]);
  });

  it("uses one live pool for the package and its cards, then drops the sold-out bundle", async () => {
    const pool = await createTestGroup({
      isPackage: true,
      maxAttendees: 2,
      name: "Twin pass",
    });
    const first = await createTestListing({
      groupId: pool.id,
      name: "East hall",
    });
    const second = await createTestListing({
      groupId: pool.id,
      name: "West hall",
    });
    for (const path of ["/order", "/listings"]) {
      await expectWarmPage(path, 3, "Twin pass", "East hall", "West hall");
    }
    await bookUnits(first.id, 1);
    for (const path of ["/order", "/listings"]) {
      const page = await expectWarmPage(path, 3, "East hall", "West hall");
      expect(page).not.toContain("Twin pass");
    }
    const { states } = await fetchAvailability(`select_${first.id}=1`);
    expect(states).toEqual({
      [`listing:${first.id}`]: { label: "", state: "selected" },
      [`listing:${second.id}`]: {
        label: "Remove East hall to add",
        state: "blocked",
      },
    });
  });

  it("checks a hidden member outside the category before it offers a package", async () => {
    await enableFeature("categories");
    const owner = await loggedIn();
    const category = await topLevel(owner, "Day passes");
    const group = await createTestGroup({
      isPackage: true,
      name: "Day and night",
    });
    const day = await createTestListing({
      groupId: group.id,
      name: "Day trip",
    });
    const night = await createTestListing({
      groupId: group.id,
      hidden: true,
      maxAttendees: 1,
      name: "Private room",
    });
    const saved = await owner.submit(`${CATEGORIES}/${category.id}/edit`, {
      groupIds: String(group.id),
      listingIds: String(day.id),
    });
    expect(saved.status).toBe(302);
    const path = `/category/${category.slug}`;
    const page = await assertPublicHtml(path, day.name, group.name);
    expect(page).not.toContain(night.slug);
    await bookUnits(night.id, 1);
    const full = await assertPublicHtml(path, day.name);
    expect(full).not.toContain(group.name);
    expect(full).not.toContain(night.name);
  });

  it("keeps one night on sale when another member fills the second night", async () => {
    await enableFeature("categories");
    const owner = await loggedIn();
    const category = await topLevel(owner, "Camps");
    const group = await createTestGroup({
      maxAttendees: 2,
      name: "Site places",
    });
    const options = { groupId: group.id, maxAttendees: 8 };
    const stay = await createDailyTestListing({
      ...options,
      durationDays: 2,
      name: "Two nights",
    });
    const short = await createDailyTestListing({
      ...options,
      name: "One night",
    });
    const pass = await createTestListing({
      groupId: group.id,
      maxAttendees: 12,
      name: "Season pass",
    });
    // Only the two-night stay appears in this category. All three share the limit.
    const saved = await owner.submit(`${CATEGORIES}/${category.id}/edit`, {
      listingIds: String(stay.id),
    });
    expect(saved.status).toBe(302);
    const start = orderDate();
    const next = addDays(start, 1);
    const link = `href="/ticket/${stay.slug}?date=${start}"`;
    const live = () => fetchAvailability(`start_date=${start}`);
    const calendar = checkAdminPage(owner);
    const available = { label: "", state: "available" };
    const soldOut = { label: "Sold Out", state: "unavailable" };
    await bookUnits(pass.id, 1);

    const checkStay = async (full: boolean) => {
      const cards = async (path: string, limit: number) => {
        const html = await expectWarmPage(
          `${path}?date=${start}`,
          limit,
          stay.name,
        );
        expect(html.includes(link), path).toBe(!full);
      };
      await cards("/listings", 5);
      await cards(`/category/${category.slug}`, 5);
      const gallery = await expectWarmPage(
        `/order?start_date=${start}`,
        5,
        stay.name,
        short.name,
      );
      expect(gallery.includes("data-order-state-label>Sold Out</span>")).toBe(
        full,
      );
      const { calls, result } = await measureWarmRequest(live, live);
      expect(calls).toBeLessThanOrEqual(4);
      expectState(result.states, stay, full ? soldOut : available);
      expectState(result.states, short, available);
      await calendar(
        `/admin/calendar?date=${next}`,
        3,
        full ? "0/8" : "1/8",
        full ? "0/12" : "1/12",
      );
    };
    await checkStay(false);
    await bookUnits(short.id, 1, next);
    await checkStay(true);
  });

  it("keeps a daily package on sale after its pool fills on one date", async () => {
    const pool = await createTestGroup({
      isPackage: true,
      maxAttendees: 1,
      name: "Lake pass",
    });
    const boat = await createDailyTestListing({
      groupId: pool.id,
      maxAttendees: 5,
      name: "Boat hire",
    });
    const full = orderDate();
    await bookUnits(boat.id, 1, full);

    await assertPublicHtml("/order", `name="select_package_${pool.id}"`);
    const packageState = async (query: string) => {
      const { states } = await fetchAvailability(query);
      return states[`package:${pool.id}`];
    };
    expect(await packageState("")).toEqual({
      label: "Pick a date to see availability",
      state: "needs_date",
    });
    expect(await packageState(`start_date=${full}`)).toEqual({
      label: "Sold Out",
      state: "unavailable",
    });
    expect(await packageState(`start_date=${addDays(full, 1)}`)).toEqual({
      label: "",
      state: "available",
    });
  });

  it("keeps the date on a redirect without a day lookup and shows the gallery for an unknown selection", async () => {
    const listing = await createDailyTestListing({ name: "Day hire" });
    const date = orderDate();
    const reads: string[] = [];
    const restore = recordQueries(reads);
    try {
      const response = await visitPage(
        `/order?select_${listing.id}=1&start_date=${date}`,
      );
      expectRedirect(
        response,
        `/ticket/${listing.slug}?q_${listing.id}=1&date=${date}`,
      );
      expect(reads.join(" ")).not.toMatch(
        /listing_attendees|attribute_option_links|FROM site_pages/,
      );
    } finally {
      restore();
    }
    await assertPublicHtml(
      `/order?select_999999=1&start_date=${date}`,
      "Day hire",
      'href="/listings"',
    );
  });

  it("skips gallery reads for a selection and live availability", async () => {
    const listing = await createTestListing({ name: "Print" });
    const reads: string[] = [];
    const restore = recordQueries(reads);
    try {
      expectRedirect(
        await selectOrder([listing.id]),
        `/ticket/${listing.slug}?q_${listing.id}=1`,
      );
      const { states } = await fetchAvailability(`select_${listing.id}=1`);
      expect(states[`listing:${listing.id}`]).toEqual({
        label: "",
        state: "selected",
      });
      expect(reads.join(" ")).not.toMatch(
        /attribute_option_links|FROM site_pages/,
      );
    } finally {
      restore();
    }
  });
});
