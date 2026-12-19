import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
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
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";

describeWithEnv("order gallery reads", { db: true, triggers: true }, () => {
  enablePublicOrder();

  it("shows the menu and selected attributes in nine calls", async () => {
    const listing = await createTestListing({ name: "Print" });
    const size = await createTestAttributeWithOptions("Size", ["Large"]);
    await assignTestAttributeOptions(listing.id, size.options);
    const visit = () =>
      assertPublicHtml("/order", 'href="/listings"', "Print", "Size", "Large");
    const { calls } = await measureWarmRequest(visit, visit);
    expect(calls).toBeLessThanOrEqual(9);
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
