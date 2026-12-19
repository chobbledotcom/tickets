import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addQuestion } from "#test/blackbox/bookings/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import {
  addLinkedReview,
  linkedProduct,
  withReviews,
} from "#test/blackbox/reviews/support.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import {
  createOptionalAddOn,
  createSave10Promo,
} from "#test-utils/reservation/helpers.ts";
import {
  enablePublicSite,
  setReviewsPageEnabled,
} from "#test-utils/settings.ts";

const warmBookingPage = async (slug: string) => {
  const path = `/ticket/${slug}`;
  const visit = () =>
    assertPublicHtml(path, `action="${path}"`, 'href="/listings"');
  const { calls, result } = await measureWarmRequest(visit, visit);
  expect(calls).toBeLessThanOrEqual(4);
  return result;
};

describeWithEnv("booking page reads", { db: true, triggers: true }, () => {
  it("serves a plain listing in four calls with a fresh form per visitor", async () => {
    await enablePublicSite();
    await setReviewsPageEnabled(false);
    const listing = await createTestListing({ name: "Concert" });
    const first = await warmBookingPage(listing.slug);
    const second = await assertPublicHtml(`/ticket/${listing.slug}`, "Concert");
    const firstToken = extractCsrfToken(first);
    const secondToken = extractCsrfToken(second);
    expect(firstToken).toMatch(/^s1\./);
    expect(secondToken).toMatch(/^s1\./);
    expect(secondToken).not.toBe(firstToken);
  });

  it("keeps the same budget for several linked reviews, newest first", () =>
    withReviews(async (app) => {
      const listing = await linkedProduct(
        app,
        "First visitor",
        "https://example.com/first",
        "Concert",
      );
      await addLinkedReview(
        app,
        "Second visitor",
        "https://example.com/second",
        `listing:${listing.id}`,
      );
      const page = await warmBookingPage(listing.slug);
      expectOrder(page, [
        "Customer reviews",
        "Second visitor",
        "First visitor",
      ]);
    }));

  it("keeps assigned questions, add-ons and the promo box in the same budget", async () => {
    const { api, app } = await openShop();
    const listing = await addListing(api, { max_attendees: 10, name: "Play" });
    await addQuestion(app, "Access needs", "listing", listing);
    await createOptionalAddOn();
    await createSave10Promo();
    const page = await warmBookingPage(listing.slug);
    expectIncludesAll(page, ["Access needs", "Programme", 'name="promoCode"']);
  });

  it("checks the current standalone flag even with a warm listing", async () => {
    const { api } = await openShop();
    const child = await addListing(api, { max_attendees: 10, name: "Balcony" });
    const parent = await addListing(api, {
      child_listing_ids: [child.id],
      max_attendees: 10,
      name: "Concert",
    });
    const path = `/ticket/${child.slug}`;
    const visitor = createApp(inProcess);
    const peer = rawDbClient();
    const setStandalone = (allowed: number) =>
      peer.execute({
        args: [allowed, child.id],
        sql: "UPDATE listings SET bookable_alone = ? WHERE id = ?",
      });
    await setStandalone(1);
    await assertPublicHtml(path, `action="${path}"`);
    await setStandalone(0);
    expect((await visitor.get(path)).status).toBe(404);
    await assertPublicHtml(`/ticket/${parent.slug}`, "Balcony");
  });
});
