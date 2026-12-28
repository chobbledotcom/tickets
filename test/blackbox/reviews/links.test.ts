/** A review shows on the product, category, news post, or page it is linked
 *  to, and its link goes when the review or the record goes. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addLinkedReview,
  fields,
  linkedProduct,
  withReviews,
} from "#test/blackbox/reviews/support.ts";
import { followed } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  createTestNewsPost,
  createTestSitePage,
} from "#test-utils/db-helpers/misc.ts";
import { setReviewsPageEnabled } from "#test-utils/settings.ts";

const reviewUrl = (kind: string): string =>
  `https://example.com/reviews/${kind}`;

const linkValues = (html: string) =>
  Array.from(
    html.matchAll(/name="reviewItems" type="checkbox" value="([^"]+)"/g),
    ([, value]) => value,
  );

describeWithEnv("linked reviews", { db: true }, () => {
  it("shows a linked review on each kind of page", () =>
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

  it("groups the link choices in review editor order", () =>
    withReviews(async (app) => {
      const group = await createTestGroup({ name: "Linkable category" });
      const listing = await createTestListing({
        groupIds: [group.id],
        name: "Linkable product",
      });
      const post = await createTestNewsPost("Linkable news");
      const page = await createTestSitePage("linkable-page");

      const html = (await app.get("/admin/site/reviews/new")).html;
      const headings = Array.from(
        html.matchAll(/<legend>(Groups|Pages|Listings|News)<\/legend>/g),
        ([, label]) => label,
      );
      expect(headings).toEqual(["Groups", "Pages", "Listings", "News"]);
      expectIncludesAll(html, [
        "<h2>Linked items</h2>",
        "This review is linked to 0 items.",
      ]);
      expect(linkValues(html)).toEqual([
        `group:${group.id}`,
        `page:${page.id}`,
        `listing:${listing.id}`,
        `news:${post.id}`,
      ]);
    }));

  it("starts with linked listings and keeps extra choices in More listings", () =>
    withReviews(async (app) => {
      const initial = await Array.fromAsync([1, 2, 3, 4, 5, 6], (number) =>
        createTestListing({ name: `Listing ${number}` }),
      );
      const extra = await createTestListing({ name: "Listing 7" });
      const extraValue = `listing:${extra.id}`;
      const firstValues = initial.map(({ id }) => `listing:${id}`);
      const disclosure = "<summary>More listings</summary>";

      const add = await app.get("/admin/site/reviews/new");
      expect(add.html.split(disclosure).map(linkValues)).toEqual([
        firstValues,
        [extraValue],
      ]);

      await addLinkedReview(
        app,
        "Selected reviewer",
        reviewUrl("selected"),
        extraValue,
      );
      const edit = await app.get("/admin/site/reviews/1/edit");
      expect(edit.html.split(disclosure).map(linkValues)).toEqual([
        [extraValue, ...firstValues.slice(0, 5)],
        firstValues.slice(5),
      ]);
    }));

  it("orders groups and news newest first", () =>
    withReviews(async (app) => {
      const groupA = await createTestGroup({ name: "Group A" });
      const groupB = await createTestGroup({ name: "Group B" });
      const newsA = await createTestNewsPost("News A");
      const newsB = await createTestNewsPost("News B");

      const html = (await app.get("/admin/site/reviews/new")).html;
      expect(linkValues(html)).toEqual([
        `group:${groupB.id}`,
        `group:${groupA.id}`,
        `news:${newsB.id}`,
        `news:${newsA.id}`,
      ]);
    }));

  it("uses the admin order for listings and pages", () =>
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
      expect(linkValues(html)).toEqual([
        `page:${pageB.id}`,
        `page:${pageA.id}`,
        `listing:${bravo.id}`,
        `listing:${charlie.id}`,
        `listing:${alpha.id}`,
      ]);
    }));

  it("uses the listing date tiers before names at the same admin place", () =>
    withReviews(async (app) => {
      const daily = await createDailyTestListing({ name: "A daily listing" });
      const later = await createTestListing({
        date: "2030-06-12",
        name: "B dated listing",
      });
      const earlier = await createTestListing({
        date: "2030-06-10",
        name: "C dated listing",
      });
      const undated = await createTestListing({ name: "D undated listing" });

      const { html } = await app.get("/admin/site/reviews/new");
      expect(linkValues(html)).toEqual(
        [undated, earlier, later, daily].map(({ id }) => `listing:${id}`),
      );
    }));

  it("moves a review from one product to another", () =>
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
      expect(edit).toContain("This review is linked to 1 item.");

      await followed(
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

  it("refuses a link to a record that is gone", () =>
    withReviews(async (app) => {
      const refused = await followed(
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

  it("removing a review or its product drops the link", () =>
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

      await followed(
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

      await followed(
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

  it("refuses a malformed item link target when creating a review", () =>
    withReviews(async (app) => {
      const refused = await followed(
        app,
        await app.submit(
          "/admin/site/reviews/new",
          {
            ...fields("Bad link", reviewUrl("bad-link")),
            reviewItems: "listing:0",
          },
          "/admin/site/reviews",
        ),
      );
      expect(refused.html).toContain("Invalid item link target");
    }));
});
