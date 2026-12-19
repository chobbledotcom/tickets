import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { assignListing, topLevel } from "#test/blackbox/categories/support.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import {
  enablePublicOrder,
  fetchAvailability,
  selectOrder,
} from "#test/features/public/order/helpers.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  assignTestAttributeOptions,
  createTestAttributeWithOptions,
} from "#test-utils/db-helpers/attributes.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { countVisits, expectWarmPage } from "#test-utils/public/page-reads.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { enableFeature } from "#test-utils/settings.ts";

describeWithEnv("order gallery reads", { db: true, triggers: true }, () => {
  enablePublicOrder();

  it("shows the menu and selected attributes in nine calls", async () => {
    const listing = await createTestListing({ name: "Print" });
    const size = await createTestAttributeWithOptions("Size", ["Large"]);
    await assignTestAttributeOptions(listing.id, size.options);
    await expectWarmPage(
      "/order",
      9,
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
      await visits.check("/listings", 9, 9, names);
      await visits.check("/order", 9, 9, names);
      await visits.check(`/category/${category.slug}`, 10, 10, names);
    };
    await checkCards(["Morning show"]);
    await addCard("Afternoon show");
    await addCard("Evening show");
    await checkCards(["Morning show", "Afternoon show", "Evening show"]);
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
