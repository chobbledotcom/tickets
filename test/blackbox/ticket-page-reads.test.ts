import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { mapSequential } from "#fp";
import { addListing, createdId, openShop } from "#test/blackbox/seed.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { expectWarmPage } from "#test-utils/public/page-reads.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

describeWithEnv("ticket page reads", { db: true, triggers: true }, () => {
  it("keeps one listing lookup for a cold ticket and its whole order at the door", async () => {
    const { api, app } = await openShop();
    const names = Array.from({ length: 10 }, (_, i) => `Concert ${i + 1}`);
    const lines = await mapSequential(async (name: string) => {
      const { id } = await addListing(api, { max_attendees: 10, name });
      return { listingId: id, quantity: 1 };
    })(names);
    const book = (ticketToken: string) =>
      createdId(api, "/api/admin/attendees", "attendee", {
        lines,
        name: "Sam Reed",
        ticketToken,
      });
    const ticket = () => assertPublicHtml("/t/concert-ticket", ...names);
    const cold = await measureWarmRequest(() => book("concert-ticket"), ticket);
    expect(cold.calls).toBeLessThanOrEqual(6);
    expect(cold.result).not.toContain("Sam Reed");
    await expectWarmPage("/t/concert-ticket", 5, ...names);

    const scan = await measureWarmRequest(
      () => book("door-ticket"),
      () => app.get("/checkin/door-ticket"),
    );
    expect(scan.result.status).toBe(200);
    expectIncludesAll(scan.result.html, ["Sam Reed", ...names]);
    expect(scan.calls).toBeLessThanOrEqual(7);
  });

  it("links only confirmed orders in token order on both success pages", async () => {
    const { api } = await openShop();
    for (const name of ["Alex", "Jo"]) {
      const listing = await addListing(api, { max_attendees: 10, name });
      await createdId(api, "/api/admin/attendees", "attendee", {
        lines: [{ listingId: listing.id, quantity: 1 }],
        name,
        ticketToken: `show-${name}`,
      });
    }
    for (const path of ["/ticket/reserved", "/payment/success"]) {
      await expectWarmPage(
        `${path}?tokens=show-Jo%2Bmissing%2Bshow-Alex`,
        2,
        'href="/t/show-Jo+show-Alex"',
      );
    }
  });
});
