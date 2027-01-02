import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { mapSequential } from "#fp";
import { FAIR_DATES, linesOnDates } from "#test/blackbox/bookings/discos.ts";
import type { App } from "#test/blackbox/driver.ts";
import { createGroup } from "#test/blackbox/feeds/support.ts";
import { addListing, createdId, openShop } from "#test/blackbox/seed.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { bookRefundedSibling } from "#test-utils/attendees/refunded-sibling.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { expectWarmPage } from "#test-utils/public/page-reads.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";

const enablePublicApi = async (app: App): Promise<void> => {
  expect(
    (
      await app.submit(
        "/admin/settings/advanced",
        { showPublicApi: "true" },
        "/admin/settings/show-public-api",
      )
    ).status,
  ).toBe(302);
};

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
    expect(cold.calls).toBeLessThanOrEqual(4);
    expect(cold.result).not.toContain("Sam Reed");
    await expectWarmPage("/t/concert-ticket", 4, ...names);

    const scan = await measureWarmRequest(
      () => book("door-ticket"),
      () => app.get("/checkin/door-ticket"),
    );
    expect(scan.result.status).toBe(200);
    expectIncludesAll(scan.result.html, ["Sam Reed", ...names]);
    expect(scan.calls).toBeLessThanOrEqual(4);
  });

  it("serves a daily listing ticket page in at most three database calls", async () => {
    const { api } = await openShop();
    const show = await addListing(api, {
      listing_type: "daily",
      max_attendees: 10,
      name: "Festival",
    });
    await expectWarmPage(`/ticket/${show.slug}`, 3, "Festival");
  });

  it("counts both dates for one customer and keeps the other customer's ticket separate", async () => {
    const { api, app } = await openShop();
    const show = await addListing(api, {
      listing_type: "daily",
      max_attendees: 10,
      name: "Festival",
    });
    const order = (ticketToken: string, dates: readonly string[]) =>
      createdId(api, "/api/admin/attendees", "attendee", {
        lines: linesOnDates(show, dates),
        name: ticketToken,
        ticketToken,
      });
    const visitor = await order("weekend", FAIR_DATES);
    const guest = await order("guest", [FAIR_DATES[0]]);
    const action = (id: number) =>
      `/admin/listing/${show.id}/attendee/${id}/checkin`;
    const admitted = await app.submit(action(visitor), { quantity: "1" });
    expect(admitted.status).toBe(302);

    const page = await app.get("/checkin/weekend+guest");
    expect(page.status).toBe(200);
    expectIncludesAll(page.html, [
      `href="${action(visitor)}?return_url=%2Fcheckin%2Fweekend%2Bguest`,
      `action="${action(guest)}"`,
    ]);
    expect(page.html.match(/Check in\/out/g)).toEqual([
      "Check in/out",
      "Check in/out",
    ]);
  });

  it("offers a direct check-in for one ticket beside a refunded package on the same listing", async () => {
    const { api, app } = await openShop();
    const group = await createGroup(api, { is_package: true, name: "Pass" });
    const show = await addListing(api, {
      group_ids: [group.id],
      max_attendees: 8,
      max_quantity: 3,
      name: "Workshop",
    });
    const buyer = await bookRefundedSibling(
      show.id,
      group.id,
      "Lee",
      "lee@example.com",
    );
    const page = await app.get(`/checkin/${buyer.ticket_token}`);
    expect(page.status).toBe(200);
    const action = `/admin/listing/${show.id}/attendee/${buyer.id}/checkin`;
    expectIncludesAll(page.html, ["Refunded", `action="${action}"`]);
    expect(page.html).not.toContain(`href="${action}?`);
  });

  it("checks the ticket and the inherited redirect without a full listing read", async () => {
    const { api, app } = await openShop();
    await app.submit("/admin/listing-defaults", {
      defaultThankYouUrl: "https://example.com/after",
    });
    const show = await addListing(api, {
      max_attendees: 10,
      name: "Dance",
      thank_you_url: "https://example.com/local",
      use_defaults: true,
    });
    const book = () =>
      createdId(api, "/api/admin/attendees", "attendee", {
        lines: [{ listingId: show.id, quantity: 1 }],
        name: "Jo",
        ticketToken: "dance-ticket",
      });
    const svg = await measureWarmRequest(book, () =>
      app.get("/t/dance-ticket/svg"),
    );
    expect(svg.result.status).toBe(200);
    expect(svg.result.html).toContain("<svg");
    expect(svg.calls).toBeLessThanOrEqual(3);
    const path = "/payment/success?tokens=dance-ticket";
    const page = await expectWarmPage(
      path,
      3,
      'href="/t/dance-ticket"',
      "url=https://example.com/after",
    );
    expect(page).not.toContain("https://example.com/local");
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
      // The token check and the failure record both count towards the limit.
      await expectWarmPage(
        `${path}?tokens=show-Jo%2Bmissing%2Bshow-Alex`,
        4,
        'href="/t/show-Jo+show-Alex"',
      );
    }
  });

  it("batches cold and warm reads for parent, package, and cart booking pages", async () => {
    const { api, app } = await openShop();
    await enablePublicApi(app);
    const sharedCap = await createGroup(api, {
      max_attendees: 10,
      name: "Hall cap",
    });
    const child = await addListing(api, {
      group_ids: [sharedCap.id],
      max_attendees: 8,
      name: "Side seat",
    });
    const parent = await addListing(api, {
      child_listing_ids: [child.id],
      group_ids: [sharedCap.id],
      max_attendees: 8,
      name: "Main hall",
    });
    const pkg = await createGroup(api, {
      is_package: true,
      max_attendees: 10,
      name: "Bundle pass",
    });
    await addListing(api, {
      child_listing_ids: [child.id],
      group_ids: [pkg.id, sharedCap.id],
      max_attendees: 8,
      name: "Bundle host",
    });
    const pkg2 = await createGroup(api, {
      is_package: true,
      max_attendees: 10,
      name: "Second bundle",
    });
    await addListing(api, {
      group_ids: [pkg2.id],
      max_attendees: 8,
      name: "Second host",
    });
    const extra = await addListing(api, {
      max_attendees: 10,
      name: "Add-on poster",
    });
    const measureCold = (label: string, path: string, expected: string[]) =>
      measureWarmRequest(
        async () => {
          await api.put(`/api/admin/listings/${extra.id}`, {
            name: `Poster ${label}`,
          });
          await api.put(`/api/admin/groups/${pkg.id}`, {
            name: "Bundle pass",
          });
        },
        () => assertPublicHtml(path, ...expected),
      );
    const seenParentSql: string[] = [];
    const stopRecording = recordQueries(seenParentSql);
    const parentCold = await measureCold("one", `/ticket/${parent.slug}`, [
      parent.slug,
      "Main hall",
      "Side seat",
    ]);
    stopRecording();
    const capQueries = seenParentSql.filter((sql) =>
      sql.includes("max_attendees > 0"),
    );
    expect(capQueries.length).toBeLessThanOrEqual(1);
    const parentWarm = await measureWarmRequest(
      () => assertPublicHtml(`/ticket/${parent.slug}`, "Main hall"),
      () =>
        assertPublicHtml(`/ticket/${parent.slug}`, "Main hall", "Side seat"),
    );
    const pkgCold = await measureCold("two", `/ticket/${pkg.slug}`, [
      "Bundle pass",
      "Bundle host",
      "Side seat",
    ]);
    const pkgWarm = await measureWarmRequest(
      () => assertPublicHtml(`/ticket/${pkg.slug}`, "Bundle pass"),
      () =>
        assertPublicHtml(`/ticket/${pkg.slug}`, "Bundle pass", "Bundle host"),
    );
    const cartCold = await measureCold(
      "three",
      `/ticket/${pkg.slug}+${extra.slug}`,
      ["Bundle pass", "Bundle host", "Side seat", "Poster three"],
    );
    const cartWarm = await measureWarmRequest(
      () =>
        assertPublicHtml(`/ticket/${pkg.slug}+${extra.slug}`, "Bundle pass"),
      () =>
        assertPublicHtml(
          `/ticket/${pkg.slug}+${extra.slug}`,
          "Bundle pass",
          "Side seat",
          "Poster",
        ),
    );
    const packageCartCold = await measureCold(
      "four",
      `/ticket/${pkg.slug}+${pkg2.slug}`,
      ["Bundle pass", "Bundle host", "Second bundle", "Second host"],
    );
    const packageCartWarm = await measureWarmRequest(
      () => assertPublicHtml(`/ticket/${pkg.slug}+${pkg2.slug}`, "Bundle pass"),
      () =>
        assertPublicHtml(
          `/ticket/${pkg.slug}+${pkg2.slug}`,
          "Bundle pass",
          "Second bundle",
        ),
    );
    const pkgApiCold = await measureWarmRequest(
      () =>
        api.put(`/api/admin/groups/${pkg.id}`, {
          name: "Bundle pass",
        }),
      () => api.get(`/api/packages/${pkg.slug}`),
    );
    expect(pkgApiCold.result.status).toBe(200);
    const pkgApiWarm = await measureWarmRequest(
      () => api.get(`/api/packages/${pkg.slug}`),
      () => api.get(`/api/packages/${pkg.slug}`),
    );
    expect(pkgApiWarm.result.status).toBe(200);
    expect(parentCold.calls).toBeLessThanOrEqual(4);
    expect(parentWarm.calls).toBeLessThanOrEqual(3);
    expect(pkgCold.calls).toBeLessThanOrEqual(4);
    expect(pkgWarm.calls).toBeLessThanOrEqual(3);
    expect(cartCold.calls).toBeLessThanOrEqual(5);
    expect(cartWarm.calls).toBeLessThanOrEqual(4);
    expect(packageCartCold.calls).toBeLessThanOrEqual(4);
    expect(packageCartWarm.calls).toBeLessThanOrEqual(3);
    expect(pkgApiCold.calls).toBeLessThanOrEqual(3);
    expect(pkgApiWarm.calls).toBeLessThanOrEqual(3);
  });

  it("rejects a package whose member belongs to another exhausted capped group", async () => {
    const { api, app } = await openShop();
    await enablePublicApi(app);
    const sharedCap = await createGroup(api, {
      max_attendees: 1,
      name: "Tight cap",
    });
    const pkg = await createGroup(api, {
      is_package: true,
      name: "Shared bundle",
    });
    const host = await addListing(api, {
      group_ids: [pkg.id, sharedCap.id],
      max_attendees: 5,
      name: "Shared host",
    });
    const sibling = await addListing(api, {
      group_ids: [sharedCap.id],
      max_attendees: 5,
      name: "Cap taker",
    });
    await createdId(api, "/api/admin/attendees", "attendee", {
      lines: [{ listingId: sibling.id, quantity: 1 }],
      name: "First buyer",
    });
    expect(host.id).toBeGreaterThan(0);

    expect((await app.get(`/ticket/${pkg.slug}`)).status).toBe(404);
    expect((await api.get(`/api/packages/${pkg.slug}`)).status).toBe(404);
  });
});
