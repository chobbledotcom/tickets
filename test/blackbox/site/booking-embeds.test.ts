/**
 * Black-box tests for `[booking:<slug>]` shortcodes on public site pages,
 * admin markdown preview, and `GET /admin/bookings/options`.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { formToken } from "#test/blackbox/settings.ts";
import { addSitePageApi } from "#test/blackbox/site/pages-support.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

const visit = (path: string) => createApp(inProcess).get(path);

const createGroupWithSlug = async (
  api: Awaited<ReturnType<typeof openShop>>["api"],
  name: string,
): Promise<{ slug: string }> => {
  const created = await api.post("/api/admin/groups", {
    max_attendees: 10,
    name,
  });
  expect(created.status).toBe(201);
  return (created.body as { group: { slug: string } }).group;
};

describeWithEnv("blackbox > booking embed shortcodes", { db: true }, () => {
  it("lists active listings and groups from /admin/bookings/options and requires auth", async () => {
    const { api, app } = await openShop();
    const zebra = await addListing(api, {
      max_attendees: 10,
      name: "Zebra Workshop",
    });
    const active = await addListing(api, {
      max_attendees: 10,
      name: "Active Workshop",
    });
    await addListing(api, {
      active: false,
      max_attendees: 10,
      name: "Paused Workshop",
    });
    const group = await createGroupWithSlug(api, "Festival Bundle");
    const early = await createGroupWithSlug(api, "Early access");

    // Unauthenticated visitor is redirected to login.
    const anon = await visit("/admin/bookings/options");
    expect(anon.status).toBe(302);

    const read = async () => {
      const response = await app.get("/admin/bookings/options");
      expect(response.status).toBe(200);
      expect(JSON.parse(response.html)).toEqual({
        bookings: [
          { kind: "listing", name: "Active Workshop", slug: active.slug },
          { kind: "listing", name: "Zebra Workshop", slug: zebra.slug },
          { kind: "group", name: "Early access", slug: early.slug },
          { kind: "group", name: "Festival Bundle", slug: group.slug },
        ],
      });
    };
    const { calls } = await measureWarmRequest(read, read);
    expect(calls).toBeLessThanOrEqual(2);
  });

  it("embeds booking iframes on public site pages and preview, never on ticket pages or footers", async () => {
    const { api, app } = await openShop();
    const listing = await addListing(api, {
      description: "See below:\n\n[booking:self-loop]",
      max_attendees: 10,
      name: "Pottery Class",
    });
    const group = await createGroupWithSlug(api, "Craft Pass");

    // Custom site page embeds both a listing and a group booking form.
    await addSitePageApi(api, {
      content: `Book now:\n\n[booking:${listing.slug}]\n\nOr grab the pass:\n\n[booking:${group.slug}]`,
      name: "Book With Us",
      slug: "book-with-us",
    });
    const page = await visit("/page/book-with-us");
    expect(page.status).toBe(200);
    expect(page.html).toContain(
      `<iframe class="booking-embed" data-booking-embed="${listing.slug}" loading="lazy" src="/ticket/${listing.slug}?iframe=true" title="Booking form"></iframe>`,
    );
    expect(page.html).toContain(
      `<iframe class="booking-embed" data-booking-embed="${group.slug}" loading="lazy" src="/ticket/${group.slug}?iframe=true" title="Booking form"></iframe>`,
    );

    // Homepage embeds the booking form too.
    await app.submit("/admin/site", {
      homepageText: `Welcome!\n\n[booking:${listing.slug}]`,
    });
    const home = await visit("/");
    expect(home.status).toBe(200);
    expect(home.html).toContain(`src="/ticket/${listing.slug}?iframe=true"`);

    // Admin markdown preview expands the shortcode and admin pages render the picker template.
    const adminSite = await app.get("/admin/site");
    expect(adminSite.html).toContain('id="md-booking-picker"');
    const preview = await app.postRaw("/admin/markdown-preview", {
      content: `[booking:${listing.slug}]`,
      csrfToken: await formToken(app, "/admin/site"),
    });
    expect(preview.status).toBe(200);
    expect(preview.html).toContain(`src="/ticket/${listing.slug}?iframe=true"`);

    // Listing descriptions on /ticket/:slug (both normal and iframe mode) never expand embeds.
    const ticketPage = await visit(`/ticket/${listing.slug}`);
    expect(ticketPage.status).toBe(200);
    expect(ticketPage.html).not.toContain("data-booking-embed");
    expect(ticketPage.html).toContain("[booking:self-loop]");

    const iframeTicket = await visit(`/ticket/${listing.slug}?iframe=true`);
    expect(iframeTicket.status).toBe(200);
    expect(iframeTicket.html).not.toContain("data-booking-embed");

    // Site footer never expands booking embeds.
    await app.submit(
      "/admin/settings/appearance",
      { siteFooter: `[booking:${listing.slug}]` },
      "/admin/settings/site-footer",
    );
    const pageWithFooter = await visit("/page/book-with-us");
    const footerMatch = pageWithFooter.html.match(
      /<footer class="site-footer">[\s\S]*?<\/footer>/,
    );
    expect(footerMatch?.[0]).toContain(`[booking:${listing.slug}]`);
    expect(footerMatch?.[0]).not.toContain("<iframe");
  });
});
