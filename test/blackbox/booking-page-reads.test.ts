import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  addPartyPack,
  addQuestion,
  openDiscos,
} from "#test/blackbox/bookings/discos.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { createGroup } from "#test/blackbox/feeds/support.ts";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import {
  addLinkedReview,
  linkedProduct,
  withReviews,
} from "#test/blackbox/reviews/support.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { extractCsrfToken, quoteTicketHtml } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { expectWarmPage } from "#test-utils/public/page-reads.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import {
  createOptionalAddOn,
  createSave10Promo,
} from "#test-utils/reservation/helpers.ts";
import {
  enablePublicSite,
  setReviewsPageEnabled,
  setupStripe,
} from "#test-utils/settings.ts";

const warmBookingPage = (slug: string) => {
  const path = `/ticket/${slug}`;
  return expectWarmPage(path, 3, `action="${path}"`, 'href="/listings"');
};

describeWithEnv("booking page reads", { db: true, triggers: true }, () => {
  it("serves a plain listing in three calls with a fresh form per visitor", async () => {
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

  it("serves a listing in a capped group in three calls", async () => {
    const { api } = await openShop();
    const group = await createGroup(api, { max_attendees: 10, name: "Club" });
    const member = await addListing(api, {
      group_ids: [group.id],
      max_attendees: 10,
      name: "Visit",
    });
    const html = await warmBookingPage(member.slug);
    expect(html).toContain("Visit");
  });

  it("keeps assigned questions, add-ons and the promo box in the same budget", async () => {
    const { api, app } = await openShop();
    const listing = await addListing(api, { max_attendees: 10, name: "Play" });
    await addQuestion(app, "Access needs", "listing", listing);
    await createOptionalAddOn();
    await createSave10Promo();
    const page = await warmBookingPage(listing.slug);
    expectIncludesAll(page, ["Access needs", "Programme", 'name="promoCode"']);
  });

  it("checks a group QR and a package QR in three calls", async () => {
    const { api } = await openShop();
    const group = await createGroup(api, { name: "Club" });
    const pack = await createGroup(api, { is_package: true, name: "Pass" });
    await addListing(api, {
      group_ids: [group.id, pack.id],
      max_attendees: 10,
      name: "Visit",
    });
    const buyer = createApp(inProcess);
    for (const target of [group, pack]) {
      const read = () => buyer.get(`/ticket/${target.slug}/qr`);
      const { calls, result } = await measureWarmRequest(read, read);
      expect(result.status).toBe(200);
      expect(result.html).toContain("<svg");
      expect(calls).toBeLessThanOrEqual(3);
    }
  });

  it("keeps hidden members off a regular group page in three calls", async () => {
    const { api } = await openShop();
    const group = await createGroup(api, {
      name: "Workshops",
      show_hidden_listings: false,
    });
    const member = { group_ids: [group.id], max_attendees: 10 };
    await addListing(api, { ...member, name: "Pottery" });
    await addListing(api, { ...member, name: "Weaving" });
    await addListing(api, { ...member, hidden: true, name: "Private class" });
    const html = await expectWarmPage(
      `/ticket/${group.slug}`,
      3,
      "Workshops",
      "Pottery",
      "Weaving",
    );
    expect(html).not.toContain("Private class");
  });

  it("keeps the same package prices alone and beside another listing", async () => {
    const { api } = await openShop();
    await setupStripe();
    const group = await createGroup(api, {
      is_package: true,
      name: "Camp kit",
    });
    const member = await addListing(api, {
      group_ids: [group.id],
      max_attendees: 10,
      max_quantity: 5,
      name: "Tent",
    });
    const saved = await api.put(`/api/admin/groups/${group.id}`, {
      package_members: [{ listing_id: member.id, price: 1250, quantity: 2 }],
    });
    expect(saved.status).toBe(200);
    const extra = await addListing(api, { max_attendees: 10, name: "Lantern" });
    const field = `packageQuantity${group.id}`;
    const checkPackage = async (
      slug: string,
      calls: number,
      ...names: string[]
    ) => {
      await expectWarmPage(
        `/ticket/${slug}`,
        calls,
        `name="${field}"`,
        "Camp kit",
        "Tent",
        "&times;2",
        ...names,
      );
      const quote = await quoteTicketHtml(slug, { [field]: "1" });
      expectIncludesAll(quote, ["2× Tent", "<td>£25</td>"]);
    };
    await checkPackage(group.slug, 3);
    await checkPackage(`${group.slug}+${extra.slug}`, 4, "Lantern");
  });

  it("counts both members against the package cap and reads it again after a sale", async () => {
    const shop = await openDiscos();
    const pack = await addPartyPack(shop, [shop.discoA, shop.discoB]);
    const path = `/ticket/${pack.slug}`;
    const field = `packageQuantity${pack.id}`;
    const buyer = createApp(inProcess);
    const buy = async (count: number) => {
      const sent = await buyer.submit(path, {
        email: "pta@example.com",
        name: "PTA Parent",
        [field]: String(count),
      });
      expect(sent.status).toBe(302);
    };
    const maxOption = (count: number) =>
      `<option value="${count}">${count}</option>`;
    await expectWarmPage(path, 3, `name="${field}"`, maxOption(5));
    await buy(3);
    const remaining = await expectWarmPage(
      path,
      3,
      `name="${field}"`,
      maxOption(2),
    );
    expect(remaining).not.toContain(maxOption(3));
    await buy(2);
    expect((await buyer.get(path)).status).toBe(404);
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
