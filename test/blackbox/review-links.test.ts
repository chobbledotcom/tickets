/** A review shows on the product, category, news post, or page it is linked
 *  to, and its link goes when the review or the record goes. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { setReviewsPageEnabled } from "#test-utils/settings.ts";
import {
  addLinkedReview,
  fields,
  follow,
  linkedProduct,
  withReviews,
} from "./reviews-support.ts";

const reviewUrl = (kind: string): string =>
  `https://example.com/reviews/${kind}`;

/** Seven saved listings in creation order. */
const sevenListings = async () => {
  const first = await createTestListing({ name: "Listing 1" });
  const second = await createTestListing({ name: "Listing 2" });
  const third = await createTestListing({ name: "Listing 3" });
  const fourth = await createTestListing({ name: "Listing 4" });
  const fifth = await createTestListing({ name: "Listing 5" });
  const sixth = await createTestListing({ name: "Listing 6" });
  const seventh = await createTestListing({ name: "Listing 7" });
  return [first, second, third, fourth, fifth, sixth, seventh] as const;
};

describeWithEnv("linked reviews", { db: true }, () => {
  test("shows a linked review on each kind of page", () =>
    withReviews(async (app) => {
      const listing = await createTestListing({ name: "Linked product" });
      const unlinked = await createTestListing({ name: "Unlinked product" });
      const group = await createTestGroup({ name: "Linked category" });
      await createTestListing({ groupIds: [group.id] });
      const post = await createTestNewsPost("Linked news");
      const page = await createTestSitePage("linked-page");
      const cases = [
        {
          href: `/ticket/${listing.slug}`,
          kind: "listing",
          name: "Product reviewer",
          target: listing,
        },
        {
          href: `/ticket/${group.slug}`,
          kind: "group",
          name: "Category reviewer",
          target: group,
        },
        {
          href: `/news/${post.slug}`,
          kind: "news",
          name: "News reviewer",
          target: post,
        },
        {
          href: `/page/${page.slug}`,
          kind: "page",
          name: "Page reviewer",
          target: page,
        },
      ];

      for (const entry of cases) {
        await addLinkedReview(
          app,
          entry.name,
          reviewUrl(entry.kind),
          `${entry.kind}:${entry.target.id}`,
        );
      }
      for (const entry of cases) {
        expectIncludesAll((await app.get(entry.href)).html, [
          "Customer reviews",
          entry.name,
        ]);
      }
      expectIncludesAll(
        (await app.get("/reviews")).html,
        cases.map((entry) => entry.name),
      );

      const productPage = (await app.get(cases[0]!.href)).html;
      expect(productPage.indexOf("Customer reviews")).toBeGreaterThan(
        productPage.lastIndexOf("</form>"),
      );
      expect((await app.get(`/ticket/${unlinked.slug}`)).html).not.toContain(
        "Customer reviews",
      );
      for (const entry of cases) {
        expect((await app.get(`${entry.href}?iframe=true`)).html).not.toContain(
          "Customer reviews",
        );
      }
      expect((await app.get("/reviews?iframe=true")).status).toBe(404);

      await setReviewsPageEnabled(false);
      expect((await app.get(cases[0]!.href)).html).not.toContain(
        cases[0]!.name,
      );
      expect((await app.get("/reviews")).status).toBe(404);
    }));

  test("orders the link kinds and shows each kind as a heading", () =>
    withReviews(async (app) => {
      const group = await createTestGroup({ name: "Linkable category" });
      const listing = await createTestListing({
        groupIds: [group.id],
        name: "Linkable product",
      });
      const post = await createTestNewsPost("Linkable news");
      const page = await createTestSitePage("linkable-page");

      const html = (await app.get("/admin/site/reviews/new")).html;
      const headings = ["Groups", "Pages", "Listings", "News"].map((label) =>
        html.indexOf(`<h3>${label}</h3>`),
      );
      for (const at of headings) expect(at).toBeGreaterThan(-1);
      expect(headings).toEqual(
        headings.toSorted((left, right) => left - right),
      );
      expectIncludesAll(html, [
        "<h2>Linked items</h2>",
        "This review is linked to 0 items, appearing at the bottom of relevant pages on your site.",
        '<div class="linked-items-grid">',
        `<input name="reviewItems" type="checkbox" value="group:${group.id}"`,
        `<input name="reviewItems" type="checkbox" value="page:${page.id}"`,
        `<input name="reviewItems" type="checkbox" value="listing:${listing.id}"`,
        `<input name="reviewItems" type="checkbox" value="news:${post.id}"`,
      ]);
      expect(html).not.toContain("Linked items (");
    }));

  test("shows six listings in admin order and hides the rest", () =>
    withReviews(async (app) => {
      const [first, second, third, fourth, fifth, sixth, seventh] =
        await sevenListings();

      const html = (await app.get("/admin/site/reviews/new")).html;
      const shown = [first, second, third, fourth, fifth, sixth];
      const moreAt = html.indexOf('<details class="linked-items-more">');
      for (const listing of shown) {
        expect(html.indexOf(`value="listing:${listing.id}"`)).toBeLessThan(
          moreAt,
        );
      }
      expect(html.indexOf(`value="listing:${seventh.id}"`)).toBeGreaterThan(
        moreAt,
      );
      expect(html).toContain("<summary>More listings</summary>");
    }));

  test("starts with linked listings and fills to six", () =>
    withReviews(async (app) => {
      const [first, second, third, fourth, fifth, sixth, seventh] =
        await sevenListings();
      await addLinkedReview(
        app,
        "Selected reviewer",
        reviewUrl("selected"),
        `listing:${seventh.id}`,
      );

      const html = (await app.get("/admin/site/reviews/1/edit")).html;
      const moreAt = html.indexOf('<details class="linked-items-more">');
      for (const listing of [seventh, first, second, third, fourth, fifth]) {
        expect(html.indexOf(`value="listing:${listing.id}"`)).toBeLessThan(
          moreAt,
        );
      }
      expect(html.indexOf(`value="listing:${seventh.id}"`)).toBeLessThan(
        html.indexOf(`value="listing:${first.id}"`),
      );
      expect(html.indexOf(`value="listing:${sixth.id}"`)).toBeGreaterThan(
        moreAt,
      );
    }));

  test("orders groups and news newest first", () =>
    withReviews(async (app) => {
      const groupA = await createTestGroup({ name: "Group A" });
      const groupB = await createTestGroup({ name: "Group B" });
      const newsA = await createTestNewsPost("News A");
      const newsB = await createTestNewsPost("News B");

      const html = (await app.get("/admin/site/reviews/new")).html;
      const at = (value: string): number => html.indexOf(`value="${value}"`);
      expect(at(`group:${groupB.id}`)).toBeLessThan(at(`group:${groupA.id}`));
      expect(at(`news:${newsB.id}`)).toBeLessThan(at(`news:${newsA.id}`));
    }));

  test("uses the admin order for listings and pages", () =>
    withReviews(async (app) => {
      const alpha = await createTestListing({ name: "Alpha" });
      const bravo = await createTestListing({ name: "Bravo" });
      const charlie = await createTestListing({ name: "Charlie" });
      const pageA = await createTestSitePage("page-a");
      const pageB = await createTestSitePage("page-b");

      await app.submit(
        "/admin/listings",
        { anchor: String(alpha.id) },
        `/admin/listing/${charlie.id}/move-before`,
      );
      await app.submit(
        "/admin/site/pages",
        { anchor: String(pageA.id) },
        `/admin/site/pages/${pageB.id}/move-before`,
      );
      await addLinkedReview(
        app,
        "Order reviewer",
        reviewUrl("order"),
        `listing:${bravo.id}`,
      );

      const html = (await app.get("/admin/site/reviews/1/edit")).html;
      const at = (value: string): number => html.indexOf(`value="${value}"`);
      expect(at(`listing:${bravo.id}`)).toBeLessThan(
        at(`listing:${charlie.id}`),
      );
      expect(at(`listing:${charlie.id}`)).toBeLessThan(
        at(`listing:${alpha.id}`),
      );
      expect(at(`page:${pageB.id}`)).toBeLessThan(at(`page:${pageA.id}`));
    }));

  test("moves a review from one product to another", () =>
    withReviews(async (app) => {
      const first = await linkedProduct(
        app,
        "Moving reviewer",
        reviewUrl("moving"),
        "First product",
      );
      const second = await createTestListing({ name: "Second product" });

      const edit = (await app.get("/admin/site/reviews/1/edit")).html;
      expect(edit).toContain(
        `checked name="reviewItems" type="checkbox" value="listing:${first.id}"`,
      );
      expect(edit).toContain(
        "This review is linked to 1 item, appearing at the bottom of relevant pages on your site.",
      );

      await follow(
        app,
        await app.submit(
          "/admin/site/reviews/1/edit",
          {
            ...fields("Moving reviewer", reviewUrl("moving")),
            reviewItems: `listing:${second.id}`,
          },
          "/admin/site/reviews/1/edit",
        ),
      );

      expect((await app.get(`/ticket/${first.slug}`)).html).not.toContain(
        "Moving reviewer",
      );
      expect((await app.get(`/ticket/${second.slug}`)).html).toContain(
        "Moving reviewer",
      );
    }));

  test("refuses a link to a record that is gone", () =>
    withReviews(async (app) => {
      const refused = await follow(
        app,
        await app.submit(
          "/admin/site/reviews/new",
          {
            ...fields("Stale reviewer", reviewUrl("stale")),
            reviewItems: "listing:999999",
          },
          "/admin/site/reviews",
        ),
      );

      expect(refused.html).toContain(
        "One or more linked items no longer exist. Please choose the items again.",
      );
      expect((await app.get("/reviews")).status).toBe(404);
    }));

  test("removing a review or its product drops the link", () =>
    withReviews(async (app) => {
      const deletedUrl = reviewUrl("product-gone");
      const stayingUrl = reviewUrl("review-gone");
      const deleted = await linkedProduct(
        app,
        "Deleted with product",
        deletedUrl,
        "Deleted product",
      );
      const staying = await linkedProduct(
        app,
        "Deleted alone",
        stayingUrl,
        "Staying product",
      );

      await follow(
        app,
        await app.submit(
          `/admin/listing/${deleted.id}/delete`,
          { confirmIdentifier: deleted.name },
          `/admin/listing/${deleted.id}/delete`,
        ),
      );
      expect((await app.get("/reviews")).html).toContain(
        "Deleted with product",
      );

      await follow(
        app,
        await app.submit(
          "/admin/site/reviews/2/delete",
          { confirmIdentifier: "Deleted alone" },
          "/admin/site/reviews/2/delete",
        ),
      );
      expect((await app.get(`/ticket/${staying.slug}`)).html).not.toContain(
        "Deleted alone",
      );
      expect((await app.get("/reviews")).html).not.toContain("Deleted alone");
    }));
});
