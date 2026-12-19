import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { DatabaseBusyError } from "#db/busy-error.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { ADMIN_NEWS } from "#test/blackbox/news/support.ts";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import {
  addLinkedReview,
  addReview,
  fields,
  withReviews,
} from "#test/blackbox/reviews/support.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { listingWithImages, makeImage } from "#test-utils/admin-images.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll, getHeader } from "#test-utils/assertions.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";
import { mockRequest } from "#test-utils/request.ts";
import {
  activateContactForm,
  disablePublicSite,
  enablePublicSite,
  setReviewsPageEnabled,
} from "#test-utils/settings.ts";

const visit = (path: string, headers: HeadersInit = {}) =>
  inProcess(mockRequest(path, { headers }));

const countVisits = () => {
  const reads: string[] = [];
  const restore = recordQueries(reads);
  return {
    [Symbol.dispose]: restore,
    async get(path: string, calls: number, headers?: HeadersInit) {
      const start = reads.length;
      const response = await visit(path, headers);
      expect(reads.length - start).toBe(calls);
      expect(reads[start]).toContain("pragma_schema_version");
      expect(reads.at(-1)).toContain("pragma_schema_version");
      return response;
    },
  };
};

describeWithEnv(
  "public content reads",
  { db: true, storage: "local", triggers: true },
  () => {
    it("serves the news index, an article and a page with the same slug in two calls each", () =>
      withReviews(async (app) => {
        const image = await makeImage("Poster");
        const content = `![Poster](img#${image.id})`;
        const picture = `src="/image/${image.filename}"`;
        const post = await createTestNewsPost("Doors open", { content });
        const page = await createTestSitePage(post.slug, {
          content,
          name: "Directions",
        });
        const other = await createTestSitePage("programme", {
          name: "Programme",
        });
        await app.submit(
          ADMIN_NEWS,
          { newsIntroText: content },
          `${ADMIN_NEWS}/intro`,
        );
        await app.submit(`${ADMIN_NEWS}/${post.id}/images`, {
          imageIds: [String(image.id)],
        });
        await addLinkedReview(
          app,
          "Reader",
          "https://example.com/reviews/article",
          `news:${post.id}`,
        );
        await assertPublicHtml("/listings");
        using visits = countVisits();
        const cases = [
          {
            expected: [
              picture,
              `href="/news/${post.slug}"`,
              `/image/${image.filenameThumb}`,
            ],
            path: "/news",
          },
          {
            expected: [
              picture,
              "<h1>Doors open</h1>",
              "news-gallery-full",
              "Reader",
            ],
            path: `/news/${post.slug}`,
          },
          {
            expected: [picture, "<h1>Directions</h1>"],
            path: `/page/${page.slug}`,
          },
          { expected: ["<h1>Programme</h1>"], path: `/page/${other.slug}` },
        ];
        for (const entry of cases) {
          const first = await visits.get(
            entry.path,
            entry.path === "/news" ? 3 : 4,
          );
          expectIncludesAll(await first.text(), entry.expected);
        }
        for (const { path, expected } of cases) {
          const warm = await visits.get(path, 2);
          expect(warm.status).toBe(200);
          expectIncludesAll(await warm.text(), [...expected, 'href="/news"']);
          const hit = await visits.get(path, 1, {
            "if-none-match": getHeader(warm, "etag"),
          });
          expect(hit.status).toBe(304);
          expect(await hit.text()).toBe("");
        }
        const frame = await visit(`/news/${post.slug}?iframe=true`);
        expect(await frame.text()).not.toContain("Reader");
        expect(frame.headers.get("etag")).toBeNull();

        await rawDbClient().batch([
          "DELETE FROM review_uses",
          "DELETE FROM image_uses",
          { args: [image.id], sql: "DELETE FROM images WHERE id = ?" },
        ]);
        for (const { path } of cases) {
          await assertPublicHtml(path);
          const refreshed = await visits.get(path, 2);
          const html = await refreshed.text();
          expect(html).not.toContain(picture);
          expect(html).not.toContain(image.filenameThumb);
          expect(html).not.toContain("news-gallery-full");
          expect(html).not.toContain("Reader");
        }
      }));

    it("serves the reviews and both pictures in three calls, then two, then one", () =>
      withReviews(async (app) => {
        const path = "/reviews";
        const intro = await makeImage("Entrance");
        const footer = await makeImage("Exit");
        const firstUrl = "https://example.com/first";
        await addReview(app, "First reviewer", firstUrl);
        await addReview(app, "Second reviewer", "https://example.com/second");
        await app.submit(
          "/admin/site/reviews",
          { reviewsIntroText: `Welcome. ![Entrance](img#${intro.id})` },
          "/admin/site/reviews/intro",
        );
        await app.submit(
          "/admin/settings/appearance",
          { siteFooter: `![Exit](img#${footer.id})` },
          "/admin/settings/site-footer",
        );
        await assertPublicHtml("/listings");
        using visits = countVisits();
        for (const calls of [3, 2]) {
          const response = await visits.get(path, calls);
          expect(response.status).toBe(200);
          const html = await response.text();
          expectIncludesAll(html, [
            'href="/reviews"',
            `src="/image/${intro.filename}" alt="Entrance"`,
            `src="/image/${footer.filename}" alt="Exit"`,
          ]);
          expectOrder(html, ["Second reviewer", "First reviewer"]);
          const match = await visits.get(path, 1, {
            "if-none-match": getHeader(response, "etag"),
          });
          expect(match.status).toBe(304);
          expect(await match.text()).toBe("");
        }
        expect((await visit("/reviews?iframe=true")).status).toBe(404);
        const privatePage = await visit(path, { cookie: "visitor=1" });
        expect(getHeader(privatePage, "cache-control")).toBe(
          "private, no-store",
        );
        expect(await privatePage.text()).toContain("First reviewer");

        await app.submit(
          "/admin/site/reviews/1/edit",
          fields("New name", firstUrl),
        );
        const edited = await visits.get(path, 3);
        expect(await edited.text()).toContain("New name");
        const updated = await visits.get(path, 2);
        expect(await updated.text()).not.toContain("First reviewer");
        const headers = { "if-none-match": getHeader(updated, "etag") };
        await setReviewsPageEnabled(false);
        expect((await visit(path, headers)).status).toBe(404);
        await setReviewsPageEnabled(true);
        await assertPublicHtml(path, "New name");
        await rawDbClient().execute({ args: [], sql: "DELETE FROM reviews" });
        const empty = await visit(path);
        expect(empty.status).toBe(404);
        expect(empty.headers.get("etag")).toBeNull();
        expect(await assertPublicHtml("/")).not.toContain('href="/reviews"');
      }));

    it("shows every picture but does not retain an oversized news index", () =>
      withReviews(async (app) => {
        const { images } = await listingWithImages(
          "Exhibition",
          Array.from({ length: 128 }, (_, index) => `Poster${index}`),
        );
        await createTestNewsPost("Exhibition opens");
        const setIntro = (count: number) =>
          app.submit(
            ADMIN_NEWS,
            {
              newsIntroText: images
                .slice(0, count)
                .map(({ id }) => `![Poster](img#${id})`)
                .join("\n\n"),
            },
            `${ADMIN_NEWS}/intro`,
          );
        await assertPublicHtml("/listings");
        using visits = countVisits();
        for (const [pictures, calls] of [
          [127, 2],
          [128, 3],
        ] as const) {
          await setIntro(pictures);
          const first = await visits.get("/news", 3);
          const warm = await visits.get("/news", calls);
          for (const response of [first, warm]) {
            const html = await response.text();
            expect(html).toContain("Exhibition opens");
            expect(html.match(/alt="Poster"/g)).toHaveLength(pictures);
          }
        }
      }));

    it("keeps each text page's own pictures and never shares a contact form", async () => {
      await enablePublicSite();
      const owner = await loggedIn();
      const terms = await makeImage("Conditions");
      const contact = await makeImage("Address");
      await owner.submit("/admin/settings/terms", {
        termsAndConditions: `![Conditions](img#${terms.id})`,
      });
      await owner.submit("/admin/site/contact", {
        contactPageText: `![Address](img#${contact.id})`,
      });
      await assertPublicHtml("/listings");
      using visits = countVisits();
      for (const calls of [3, 2]) {
        for (const [path, image] of [
          ["/terms", terms],
          ["/contact", contact],
        ] as const) {
          const response = await visits.get(path, calls);
          expect(await response.text()).toContain(
            `src="/image/${image.filename}"`,
          );
          const match = await visits.get(path, 1, {
            "if-none-match": getHeader(response, "etag"),
          });
          expect(match.status).toBe(304);
        }
      }

      await activateContactForm();
      const formToken = async () => {
        const response = await visit("/contact");
        expect(response.headers.get("etag")).toBeNull();
        expect(getHeader(response, "cache-control")).toBe("private, no-store");
        const html = await response.text();
        expect(html).toContain(`src="/image/${contact.filename}"`);
        return extractCsrfToken(html);
      };
      const first = await formToken();
      expect(first).toMatch(/^s1\./);
      expect(await formToken()).not.toBe(first);
    });

    it("drops only the oldest page when the seventeenth slug arrives", async () => {
      await enablePublicSite();
      const pages = await Promise.all(
        Array.from({ length: 17 }, (_, index) =>
          createTestSitePage(`room-${index}`),
        ),
      );
      await assertPublicHtml("/listings");
      using visits = countVisits();
      for (const page of pages) {
        await assertPublicHtml(`/page/${page.slug}`, `<h1>${page.name}</h1>`);
      }
      const retained = await visits.get("/page/room-1", 2);
      expect(await retained.text()).toContain("<h1>Page room-1</h1>");
      const evicted = await visits.get("/page/room-0", 4);
      expect(await evicted.text()).toContain("<h1>Page room-0</h1>");
    });

    it("refreshes the robots header and drops a deleted article after a peer write", async () => {
      await enablePublicSite();
      const post = await createTestNewsPost("Retired post");
      const page = await createTestSitePage("directions");
      const article = `/news/${post.slug}`;
      const path = `/page/${page.slug}`;
      await assertPublicHtml("/listings");
      const before = await visit(path);
      expect(getHeader(before, "x-robots-tag")).toBe("index, follow");
      const tag = getHeader(await visit(article), "etag");
      await rawDbClient().batch([
        {
          args: [page.id],
          sql: "UPDATE site_pages SET hidden = 1 WHERE id = ?",
        },
        { args: [post.id], sql: "DELETE FROM news_posts WHERE id = ?" },
      ]);
      const hidden = await visit(path, {
        "if-none-match": getHeader(before, "etag"),
      });
      expect(hidden.status).toBe(200);
      expect(getHeader(hidden, "x-robots-tag")).toBe("noindex, nofollow");
      expect(await hidden.text()).not.toContain('href="/news"');
      expect((await visit(article, { "if-none-match": tag })).status).toBe(404);
      expect((await visit("/news")).status).toBe(404);
      await disablePublicSite();
      for (const address of [path, article, "/news"]) {
        expect(getHeader(await visit(address), "location")).toBe(
          "/admin/login",
        );
      }
    });

    it("does not publish a private read or a row from a failed render", async () => {
      await enablePublicSite();
      const page = await createTestSitePage("hours", {
        content: "Tuesday only",
      });
      const path = `/page/${page.slug}`;
      await assertPublicHtml("/listings");
      const { calls, result } = await measureWarmRequest(
        async () => {
          const personal = await visit(path, { cookie: "visitor=1" });
          expect(await personal.text()).toContain("Tuesday only");
          expect(getHeader(personal, "cache-control")).toBe(
            "private, no-store",
          );
          using _busy = stub(rawDbClient(), "batch", () => {
            throw new DatabaseBusyError();
          });
          const failed = await visit(path);
          expect(failed.status).toBe(503);
          expect(failed.headers.get("etag")).toBeNull();
        },
        () => visit(path),
      );
      expect(calls).toBe(4);
      expect(result.status).toBe(200);
      expect(await result.text()).toContain("Tuesday only");
    });
  },
);
