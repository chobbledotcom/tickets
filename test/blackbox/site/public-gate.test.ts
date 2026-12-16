/**
 * Every public-site route redirects to `/admin/login` while the Site feature is
 * off, even when real records exist for every public surface (and before any
 * slug lookup can 404). Turning Site on serves each seeded page with 200.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addListing,
  createdId,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { boxText, followed } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** Seed one live record on every public-site surface and return all seeded
 *  public paths plus unknown-slug probes. */
const seedPublicSite = async () => {
  const app = await loggedInWithFeatures();
  const api = await openApi(app);

  const listing = await addListing(api, {
    max_attendees: 10,
    name: "Opening Show",
  });
  const categoryId = await createdId(api, "/api/admin/categories", "category", {
    name: "Shows",
  });
  expect(
    (await api.put(`/api/admin/categories/${categoryId}`, { slug: "shows" }))
      .status,
  ).toBe(200);
  expect(
    (
      await api.put(`/api/admin/listings/${listing.id}`, {
        category_ids: [categoryId],
      })
    ).status,
  ).toBe(200);

  expect(
    (
      await api.post("/api/admin/site-pages", {
        content: "About us.",
        name: "About",
        slug: "about",
      })
    ).status,
  ).toBe(201);
  expect(
    (await api.put("/api/admin/site-pages/contact", { content: "Write to us" }))
      .status,
  ).toBe(200);
  expect(
    (await api.put("/api/admin/site-pages/terms", { content: "Plain terms" }))
      .status,
  ).toBe(200);

  const newsPage = await followed(
    app,
    await app.submit(
      "/admin/site/news/new",
      { content: "Launch details.", name: "Launch Day" },
      "/admin/site/news",
    ),
  );
  const newsSlug = boxText(newsPage.html, "slug");

  expect(
    (
      await api.post("/api/admin/reviews", {
        date: "2026-11-24",
        name: "Pat",
        rating: 5,
        text: "Great show.",
        url: "https://example.com/review",
      })
    ).status,
  ).toBe(201);
  await app.submit("/admin/site", {
    homepageText: "# Welcome",
    websiteTitle: "Lantern Hall",
  });
  await app.submit(
    "/admin/site/order",
    { orderEnabled: "true" },
    "/admin/site/order/toggle",
  );
  await app.submit(
    "/admin/site/reviews",
    { reviewsEnabled: "true" },
    "/admin/site/reviews/toggle",
  );

  const htmlPaths = [
    "/",
    "/listings",
    "/contact",
    "/terms",
    "/order",
    "/news",
    `/news/${newsSlug}`,
    "/page/about",
    "/reviews",
    "/category/shows",
  ];
  const livePaths = [
    ...htmlPaths,
    "/feeds/news.rss",
    "/feeds/listings.rss",
    "/feeds/listings.ics",
  ];
  const unknownPaths = [
    "/news/no-such-post",
    "/page/no-such-page",
    "/category/no-such-category",
  ];
  return { app, htmlPaths, livePaths, unknownPaths };
};

describeWithEnv("blackbox > public site gate", { db: true }, () => {
  it("serves every seeded public route while Site is on and redirects every route to /admin/login once Site is off", async () => {
    const { app, htmlPaths, livePaths, unknownPaths } = await seedPublicSite();
    const visitor = createApp(inProcess);

    const htmlSet = new Set(htmlPaths);
    const onFailures = (
      await Promise.all(
        livePaths.map(async (path) => {
          const page = await visitor.get(path);
          if (page.status !== 200) return `${path} answered ${page.status}`;
          if (!htmlSet.has(path)) return null;
          if (page.html.includes("<h1>Lantern Hall</h1>")) {
            return `${path} rendered site-name <h1>`;
          }
          if (!/<title>[^<]*Lantern Hall[^<]*<\/title>/.test(page.html)) {
            return `${path} omitted websiteTitle from <title>`;
          }
          return null;
        }),
      )
    ).filter((line): line is string => line !== null);
    expect(onFailures).toEqual([]);

    await app.submit("/admin/features/site", { enabled: null });

    const offFailures = (
      await Promise.all(
        [...livePaths, ...unknownPaths].map(async (path) => {
          const page = await visitor.get(path);
          return page.status === 302 && page.location === "/admin/login"
            ? null
            : `GET ${path} answered ${page.status} (${page.location})`;
        }),
      )
    ).filter((line): line is string => line !== null);
    expect(offFailures).toEqual([]);
  });
});
