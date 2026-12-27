import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { cancelPageResponse } from "#features/api/payment-processing/cancel.ts";
import type {
  SessionMetadata,
  ValidatedPaymentSession,
} from "#shared/payments.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createHiddenPackageGroup,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { singleItem, webhookMeta } from "#test-utils/factories.ts";
import { makeParent } from "#test-utils/parents.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

/** A cancelled checkout carrying the given lines. The buyer never paid, so the
 *  session has no payment to point at. */
const cancelledSession = (items: string): ValidatedPaymentSession => ({
  amountTotal: 0,
  currency: "GBP",
  id: "cs_cancelled",
  metadata: webhookMeta({
    email: "john@example.com",
    items,
    name: "John",
  }) satisfies SessionMetadata,
  // Nothing was paid, so there is no payment to point at.
  paymentReference: "",
  paymentStatus: "unpaid",
  provider: "stripe",
});

/** One package line: a member bought as part of the bundle it hangs off. */
const packageLine = (listingId: number, groupId: number): string =>
  JSON.stringify([{ e: listingId, k: "p", p: 1000, q: 1, r: groupId }]);

/** Renders the cancel page and hands back the markup plus anything the page
 *  asked to be written to the log. */
const renderCancelPage = async (items: string) => {
  const logged: string[] = [];
  const response = await cancelPageResponse(cancelledSession(items), (detail) =>
    logged.push(detail),
  );
  return { html: await response.text(), logged, status: response.status };
};

describeWithEnv("the page a cancelled checkout lands on", { db: true }, () => {
  it("offers the listing's own page to try again", async () => {
    const listing = await createTestListing({
      maxAttendees: 50,
      unitPrice: 1000,
    });

    const { html, status } = await renderCancelPage(
      singleItem(listing.id, 1, 1000),
    );

    expect(status).toBe(200);
    assertStringIncludes(html, `/ticket/${listing.slug}`);
  });

  it("offers the first listing's page when the order had several lines", async () => {
    const first = await createTestListing({
      maxAttendees: 50,
      unitPrice: 1000,
    });
    const second = await createTestListing({
      maxAttendees: 50,
      unitPrice: 2000,
    });

    const { html } = await renderCancelPage(
      JSON.stringify([
        { e: first.id, p: 1000, q: 1 },
        { e: second.id, p: 4000, q: 2 },
      ]),
    );

    assertStringIncludes(html, `/ticket/${first.slug}`);
    assert(!html.includes(`/ticket/${second.slug}`));
  });

  it("offers the bundle's page when the order bought a package", async () => {
    // A member's own page may hide members or use different prices, so the
    // bundle's page is the one that re-offers what was being bought.
    const group = await createTestGroup({
      isPackage: true,
      name: "Cancel Pkg",
      slug: "cancel-pkg-direct",
    });
    const member = await createTestListing({
      groupId: group.id,
      maxAttendees: 50,
      unitPrice: 1000,
    });

    const { html } = await renderCancelPage(packageLine(member.id, group.id));

    assertStringIncludes(html, `/ticket/${group.slug}`);
    assert(!html.includes(`/ticket/${member.slug}`));
  });

  /** A package with its second member deactivated, so the bundle's page is
   * gone while the first member's standalone page still serves. */
  const deadBundle = async (
    makeGroup: () => Promise<{ id: number; slug: string }>,
  ) => {
    const group = await makeGroup();
    const member = await createTestListing({
      groupId: group.id,
      maxAttendees: 50,
      unitPrice: 1000,
    });
    const turnedOff = await createTestListing({
      groupId: group.id,
      maxAttendees: 50,
      unitPrice: 1000,
    });
    await getDb().execute(
      sql`UPDATE listings SET active = 0 WHERE id = ${turnedOff.id}`,
    );
    return { group, member };
  };

  it("retries the first available package in checkout order, not id order", async () => {
    const line = async (name: string) => {
      const group = await createTestGroup({ isPackage: true, name });
      const member = await createTestListing({
        groupId: group.id,
        name: `${name} ticket`,
        unitPrice: 1000,
      });
      return {
        group,
        item: { e: member.id, k: "p", p: 1000, q: 1, r: group.id },
      };
    };
    const last = await line("Last option");
    const next = await line("Next option");
    const first = await deadBundle(() =>
      createHiddenPackageGroup("First option"),
    );
    const items = JSON.stringify([
      { ...next.item, e: first.member.id, r: first.group.id },
      next.item,
      last.item,
    ]);
    const read = () => withRequestContext(() => renderCancelPage(items));
    const { calls, result } = await measureWarmRequest(read, read);
    expect(result.html).toContain(`/ticket/${next.group.slug}`);
    expect(result.html).not.toContain(`/ticket/${first.member.slug}`);
    expect(result.html).not.toContain(`/ticket/${last.group.slug}`);
    expect(calls).toBeLessThanOrEqual(4);
  });

  it("offers the member's page when the bundle can no longer be bought", async () => {
    // A package is all or nothing, so turning off a second member leaves the
    // bundle incomplete and its page gone.
    const { group, member } = await deadBundle(() =>
      createTestGroup({
        isPackage: true,
        name: "Dead Bundle",
        slug: "dead-bundle-direct",
      }),
    );

    const { html } = await renderCancelPage(packageLine(member.id, group.id));

    assertStringIncludes(html, `/ticket/${member.slug}`);
    assert(!html.includes(`/ticket/${group.slug}`));
  });

  it("keeps a concealed member private when the bundle can no longer be bought", async () => {
    // The hidden bundle became unbookable, but a live standalone page is not
    // permission to name its member — the buyer only ever chose the bundle.
    const { group, member } = await deadBundle(() =>
      createHiddenPackageGroup("Dead Private Bundle"),
    );

    const { html } = await renderCancelPage(packageLine(member.id, group.id));

    assertStringIncludes(html, "Payment Cancelled");
    assert(!html.includes(`/ticket/${member.slug}`));
  });

  it("keeps a member private when the package no longer resolves", async () => {
    // An unresolved package grants no evidence for naming the first member.
    const member = await createTestListing({
      maxAttendees: 50,
      unitPrice: 1000,
    });
    const { html } = await renderCancelPage(packageLine(member.id, 99999));

    assert(!html.includes(`/ticket/${member.slug}`));
  });

  it("offers no retry when the package became a regular group", async () => {
    // The group still serves, but as a plain group it no longer sells the
    // bundle this checkout bought — and the conversion leaves the buyer's
    // package path with no display, so neither link is honest.
    const group = await createTestGroup({
      isPackage: true,
      name: "Converted Bundle",
      slug: "converted-bundle",
    });
    const member = await createTestListing({
      groupId: group.id,
      maxAttendees: 50,
      unitPrice: 1000,
    });
    await records.groups.update(group.id, { isPackage: false });

    const { html } = await renderCancelPage(packageLine(member.id, group.id));

    assertStringIncludes(html, "Payment Cancelled");
    assert(!html.includes(`/ticket/${group.slug}`));
    assert(!html.includes(`/ticket/${member.slug}`));
  });

  it("offers no retry link for a cancelled balance checkout", async () => {
    // The synthetic balance line references a listing but selects no path.
    const listing = await createTestListing({
      maxAttendees: 50,
      unitPrice: 1000,
    });
    const session = {
      ...cancelledSession(singleItem(listing.id, 1, 500)),
      metadata: webhookMeta({
        balance_attendee_id: "1",
        email: "b@example.com",
        items: singleItem(listing.id, 1, 500),
        name: "Buyer",
      }) satisfies SessionMetadata,
    };
    const { logged } = { logged: [] as string[] };
    const response = await cancelPageResponse(session, (detail) =>
      logged.push(detail),
    );

    const html = await response.text();
    assertStringIncludes(html, "Payment Cancelled");
    assert(!html.includes(`/ticket/${listing.slug}`));
  });

  it("offers nothing to try again when the listing lost its own page", async () => {
    // The child had its own page when the checkout began. It is a plain child
    // now, so that page is gone and a link to it would dead-end.
    const { child } = await makeParent({
      children: [{ maxAttendees: 50, unitPrice: 1000 }],
    });

    const { html, status } = await renderCancelPage(
      singleItem(child.id, 1, 1000),
    );

    expect(status).toBe(200);
    assert(!html.includes(`/ticket/${child.slug}`));
  });

  // Without a listing there is no page to show and nothing to try again, so
  // each of these ends the same way — and says so in the log, because a paid
  // buyer landing here is something the owner needs to see.
  for (const [name, items, listingId] of [
    ["the listing has been deleted", singleItem(99999, 1, 0), 99999],
    ["the order bought nothing", "[]", 0],
    ["what was bought cannot be read", "not-json", 0],
    ["a line names no listing", JSON.stringify([{ e: 0, p: 1, q: 1 }]), 0],
  ] as const) {
    it(`says the listing was not found when ${name}`, async () => {
      const { html, logged, status } = await renderCancelPage(items);

      expect(status).toBe(404);
      assertStringIncludes(html, "We could not find your order.");
      expect(logged).toEqual([
        `Listing not found (session=cs_cancelled, listingId=${listingId})`,
      ]);
    });
  }
});
