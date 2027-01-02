import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { getAttendeesByListingIds } from "#db/listings/attendees.ts";
import { settings } from "#db/settings.ts";
import {
  getFromEmailIfConfigured,
  handleTicketQrGet,
} from "#features/public/ticket-routes.ts";
import { addPageItem } from "#features/site-pages/items-db.ts";
import { handleRequest } from "#routes";
import { hostEmail } from "#shared/email/index.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { submitMultiTicketForm, submitTicketForm } from "#test-utils/csrf.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestGroup,
  updateTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { validEmail } from "#test-utils/email.ts";
import { mockRequest } from "#test-utils/request.ts";
import {
  connectResendProvider,
  enablePublicSite,
  seedEmailSettings,
} from "#test-utils/settings.ts";
import type { ListingWithCount } from "#types";

/** Submit a purchase-only order and return the reserved page's redirect. */
const reservedOrder = async (slug: string): Promise<string> => {
  const response = await submitTicketForm(slug, {
    email: "jane@example.com",
    name: "Jane Doe",
  });
  const location = response.headers.get("location") ?? "";
  assertStringIncludes(location, "/ticket/reserved?tokens=");
  return location;
};

describeWithEnv("public ticket routes", { db: true }, () => {
  afterEach(() => {
    hostEmail.resetOverride();
  });

  it("a booking page highlights its listing's nav chain", async () => {
    await enablePublicSite();
    const visit = await createTestSitePage("visit", { name: "Visit" });
    const listing = await createTestListing({ name: "Kayak Tour" });
    const sibling = await createTestListing({ name: "Harbour Walk" });
    await addPageItem(visit.id, "listing", listing.id);
    await addPageItem(visit.id, "listing", sibling.id);

    const response = await handleRequest(
      mockRequest(`/ticket/${listing.slug}`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    // The listing's page's submenu bar renders, the current listing is its
    // active node, and the sibling sits beside it.
    expectIncludesAll(html, [
      'aria-label="Visit"',
      `<a class="active" href="/ticket/${listing.slug}">`,
      `href="/ticket/${sibling.slug}"`,
    ]);
  });

  it("a multi-item combo booking page keeps the unhighlighted menu", async () => {
    await enablePublicSite();
    const visit = await createTestSitePage("visit", { name: "Visit" });
    const first = await createTestListing({ name: "Kayak Tour" });
    const second = await createTestListing({ name: "Harbour Walk" });
    await addPageItem(visit.id, "listing", first.id);
    await addPageItem(visit.id, "listing", second.id);

    const response = await handleRequest(
      mockRequest(`/ticket/${first.slug}+${second.slug}`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    // No page's submenu renders and no menu entry is active: a combo
    // highlights no chain.
    assert(!html.includes('aria-label="Visit"'));
    assert(!html.includes('class="active" href='));
  });

  it("a listing's QR answers with an SVG of its ticket address", async () => {
    await enablePublicSite();
    const listing = await createTestListing({ name: "Kayak Tour" });
    const response = await handleTicketQrGet(mockRequest("/"), {
      slug: listing.slug,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    assertStringIncludes(await response.text(), "svg");
  });

  it("an unknown slug has no QR", async () => {
    const response = await handleTicketQrGet(mockRequest("/"), {
      slug: "no-such-thing",
    });
    expect(response.status).toBe(404);
  });

  it("an inactive listing has neither a page nor a QR", async () => {
    await enablePublicSite();
    const listing = await createTestListing({ name: "Closed Tour" });
    await deactivateTestListing(listing.id);
    const qr = await handleTicketQrGet(mockRequest("/"), {
      slug: listing.slug,
    });
    expect(qr.status).toBe(404);
    const page = await handleRequest(mockRequest(`/ticket/${listing.slug}`));
    expect(page.status).toBe(404);
  });

  it("a group's QR exists only while the group offers something bookable", async () => {
    await enablePublicSite();
    // A memberless group renders no bookable quantity, so its QR 404s.
    const empty = await createTestGroup({ name: "Empty Barn" });
    const refused = await handleTicketQrGet(mockRequest("/"), {
      slug: empty.slug,
    });
    expect(refused.status).toBe(404);

    const bookable = await createTestGroup({ name: "Full Barn" });
    await createTestListing({ groupId: bookable.id, name: "Full Barn Stall" });
    const served = await handleTicketQrGet(mockRequest("/"), {
      slug: bookable.slug,
    });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/svg+xml");
  });

  it("the ticket page answers a group slug the listing path cannot", async () => {
    await enablePublicSite();
    const group = await createTestGroup({ name: "Stargazing" });
    await createTestListing({ groupId: group.id, name: "Stargazing Slot" });
    const response = await handleRequest(mockRequest(`/ticket/${group.slug}`));
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), "Stargazing");
  });

  /** An opted-out group with two public tiers and one hidden tier — the group
   * page's placement of the hidden tier is what these tests assert. */
  const optedOutGroup = async (
    name: string,
  ): Promise<{
    group: Awaited<ReturnType<typeof createTestGroup>>;
    hiddenTier: ListingWithCount;
    publicTier: ListingWithCount;
  }> => {
    const group = await createTestGroup({ name, showHiddenListings: false });
    // Two public tiers: the group page then renders one named row per tier,
    // which the hidden member's row must not join (with a single public tier
    // the page is single-listing and shows no row names at all).
    const publicTier = await createTestListing({
      groupId: group.id,
      maxAttendees: 5,
      name: `${name} Lesson 0`,
      purchaseOnly: true,
      thankYouUrl: "",
    });
    await createTestListing({
      groupId: group.id,
      maxAttendees: 10,
      name: `${name} Lesson 1`,
      purchaseOnly: true,
      thankYouUrl: "",
    });
    const hiddenTier = await createTestListing({
      groupId: group.id,
      hidden: true,
      maxAttendees: 10,
      name: `${name} Secret Tier`,
      purchaseOnly: true,
      thankYouUrl: "",
    });
    return { group, hiddenTier, publicTier };
  };

  it("a group page omits a hidden tier the group opted out of, on render and on submission", async () => {
    await enablePublicSite();
    const { group, hiddenTier, publicTier } =
      await optedOutGroup("Surf Society");

    const response = await handleRequest(mockRequest(`/ticket/${group.slug}`));
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, ["Surf Society Lesson 0", "Surf Society Lesson 1"]);
    assert(!html.includes("Surf Society Secret Tier"));

    // A crafted quantity field cannot book the hidden tier either: the
    // submission prices the page's own listing set, which no longer has it.
    const booking = await submitMultiTicketForm(group.slug, {
      email: "buyer@example.com",
      name: "Jane Doe",
      [`quantity${publicTier.id}`]: "1",
      [`quantity${hiddenTier.id}`]: "3",
    });
    expect(booking.status).toBe(302);
    const bookingLocation = booking.headers.get("location");
    assert(bookingLocation !== null);
    assertStringIncludes(bookingLocation, "/ticket/reserved");
    const [publicRows, hiddenRows] = await Promise.all([
      getAttendeesByListingIds([publicTier.id], true),
      getAttendeesByListingIds([hiddenTier.id], true),
    ]);
    expect(publicRows).toHaveLength(1);
    expect(hiddenRows).toHaveLength(0);

    // The hidden tier keeps its own direct page.
    const direct = await handleRequest(
      mockRequest(`/ticket/${hiddenTier.slug}`),
    );
    expect(direct.status).toBe(200);
  });

  it("a group whose only tier is hidden and opted out has no public page", async () => {
    await enablePublicSite();
    const group = await createTestGroup({
      name: "Fan Club",
      showHiddenListings: false,
    });
    await createTestListing({
      groupId: group.id,
      hidden: true,
      maxAttendees: 10,
      name: "Fan Club Secret Tier",
      purchaseOnly: true,
      thankYouUrl: "",
    });

    const response = await handleRequest(mockRequest(`/ticket/${group.slug}`));
    expect(response.status).toBe(404);
    const listings = await handleRequest(mockRequest("/listings"));
    assert(!(await listings.text()).includes("Fan Club"));
  });

  it("a group that unticks the box stops showing its hidden tier", async () => {
    await enablePublicSite();
    const group = await createTestGroup({ name: "Board Game Club" });
    const publicTier = await createTestListing({
      groupId: group.id,
      maxAttendees: 5,
      name: "Board Game Club Lesson",
      purchaseOnly: true,
      thankYouUrl: "",
    });
    await createTestListing({
      groupId: group.id,
      hidden: true,
      maxAttendees: 10,
      name: "Board Game Club Secret Tier",
      purchaseOnly: true,
      thankYouUrl: "",
    });

    const shown = await handleRequest(mockRequest(`/ticket/${group.slug}`));
    assertStringIncludes(await shown.text(), "Board Game Club Secret Tier");

    await updateTestGroup(group.id, { showHiddenListings: false });
    const cleared = await handleRequest(
      mockRequest(`/ticket/${group.slug}?q_${publicTier.id}=1`),
    );
    expect(cleared.status).toBe(200);
    assert(!(await cleared.text()).includes("Board Game Club Secret Tier"));
  });

  /** Book one purchase-only listing and read its reserved page. */
  const reservedPageHtml = async (name: string): Promise<string> => {
    await enablePublicSite();
    const listing = await createTestListing({
      maxAttendees: 50,
      name: name,
      purchaseOnly: true,
      thankYouUrl: "",
    });
    return await (
      await handleRequest(mockRequest(await reservedOrder(listing.slug)))
    ).text();
  };

  it("the reserved page links a one-listing order's ticket, and hides the from-address while email is off", async () => {
    const html = await reservedPageHtml("Quiet Order");
    assertStringIncludes(html, "Thank you for your order");
    expect(html).toMatch(/\/t\/[A-Za-z0-9+-]+/);
    assert(!html.includes("will be sent from"));

    // With no tokens at all the page still renders, and still names no sender.
    const bare = await (
      await handleRequest(mockRequest("/ticket/reserved"))
    ).text();
    assertStringIncludes(bare, "Thank you for your order");
    assert(!bare.includes("will be sent from"));
  });

  it("the reserved page names the sending address once email is configured", async () => {
    await connectResendProvider();
    await settings.update.businessEmail("owner@example.com");
    const html = await reservedPageHtml("Chatty Order");
    assertStringIncludes(html, "sent from owner@example.com");
  });

  it("a two-order reserved page joins its tokens, and a space still resolves them", async () => {
    await enablePublicSite();
    const kayak = await createTestListing({
      maxAttendees: 50,
      name: "Reserved Kayak",
      purchaseOnly: true,
      thankYouUrl: "",
    });
    const sauna = await createTestListing({
      maxAttendees: 50,
      name: "Reserved Sauna",
      purchaseOnly: true,
      thankYouUrl: "",
    });
    const tokenOf = async (slug: string): Promise<string> =>
      new URL(await reservedOrder(slug), "http://localhost").searchParams.get(
        "tokens",
      ) ?? "";
    const tokens = `${await tokenOf(kayak.slug)}+${await tokenOf(sauna.slug)}`;

    // The booking CTA carries both tokens joined by the URL's own "+".
    const html = await (
      await handleRequest(mockRequest(`/ticket/reserved?tokens=${tokens}`))
    ).text();
    assertStringIncludes(html, `/t/${tokens}`);

    // A space where the URL shows "+" resolves to the same order.
    const spaced = await (
      await handleRequest(
        mockRequest(`/ticket/reserved?tokens=${tokens.replaceAll("+", " ")}`),
      )
    ).text();
    assertStringIncludes(spaced, `/t/${tokens}`);
  });

  it("a single package slug renders the package form, not the cart", async () => {
    await enablePublicSite();
    const group = await createTestGroup({
      description: "The package page names what the group page says.",
      isPackage: true,
      name: "Solo Pkg",
    });
    await createTestListing({ groupId: group.id, name: "Solo Pkg Stall" });
    const response = await handleRequest(mockRequest(`/ticket/${group.slug}`));
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      `name="packageQuantity${group.id}"`,
      // Only the group fallback renders the description; the lone-package cart
      // path would drop it.
      "The package page names what the group page says.",
    ]);
  });

  it("a package booked beside a listing renders the cart's package section", async () => {
    await enablePublicSite();
    // Only the cart path can render a package next to a standalone listing;
    // the listing-only path cannot resolve the package slug.
    const group = await createTestGroup({ isPackage: true, name: "Combo Pkg" });
    await createTestListing({
      groupId: group.id,
      name: "Combo Pkg Stall",
      unitPrice: 1000,
    });
    const addon = await createTestListing({ name: "Combo Addon" });
    const response = await handleRequest(
      mockRequest(`/ticket/${group.slug}+${addon.slug}`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expectIncludesAll(html, [
      `name="packageQuantity${group.id}"`,
      "Combo Pkg Stall",
      "Combo Addon",
    ]);
  });

  it("a multi-slug page renders the cart, and a mixed unknown cart stays 404", async () => {
    await enablePublicSite();
    const kayak = await createTestListing({ name: "Cart Kayak" });
    const sauna = await createTestListing({ name: "Cart Sauna" });
    const cart = await handleRequest(
      mockRequest(`/ticket/${kayak.slug}+${sauna.slug}`),
    );
    expect(cart.status).toBe(200);
    const html = await cart.text();
    expectIncludesAll(html, ["Cart Kayak", "Cart Sauna"]);

    const group = await createTestGroup({ name: "Cart Decoy Group" });
    await createTestListing({ groupId: group.id, name: "Cart Decoy Stall" });
    const mixed = await handleRequest(
      mockRequest(`/ticket/${group.slug}+no-such-listing`),
    );
    expect(mixed.status).toBe(404);
  });

  describe("getFromEmailIfConfigured", () => {
    it("gives an empty string when nothing is configured", async () => {
      hostEmail.setOverride(null);
      expect(await getFromEmailIfConfigured()).toBe("");
    });

    it("falls back to the host's from-address", async () => {
      hostEmail.setOverride({
        apiKey: "key",
        fromAddress: validEmail("host@example.com"),
        provider: "resend",
      });
      expect(await getFromEmailIfConfigured()).toBe("host@example.com");
    });

    it("prefers the site's own from-address over the host's", async () => {
      hostEmail.setOverride({
        apiKey: "key",
        fromAddress: validEmail("host@example.com"),
        provider: "resend",
      });
      await seedEmailSettings({
        apiKey: "re_test_key",
        from: "site@example.com",
        provider: "resend",
      });
      expect(await getFromEmailIfConfigured()).toBe("site@example.com");
    });
  });
});
