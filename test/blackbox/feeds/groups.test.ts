/**
 * Public listing feed group rules: derived metadata priority and fallbacks,
 * hidden/closed/purchase-only/hidden-child boundaries, multi-group membership,
 * and package concealment.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  createGroup,
  fetchFeed,
  veventBlocks,
} from "#test/blackbox/feeds/support.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > public listing feed groups", { db: true }, () => {
  it("derives fallback description, earliest open date, and date-ordered location while ignoring hidden and closed overrides", async () => {
    const { api } = await openShop();
    const concert = await createGroup(api, { name: "Autumn Concert" });
    await addListing(api, {
      date: "2026-10-10T20:45:00Z",
      description: "Late encore description",
      group_ids: [concert.id],
      location: "Late Room",
      max_attendees: 50,
      name: "Late Encore",
    });
    await addListing(api, {
      date: "2026-10-10T19:30:00Z",
      description: "",
      group_ids: [concert.id],
      location: "",
      max_attendees: 50,
      name: "A Doors Bare",
    });
    await addListing(api, {
      date: "2026-10-10T19:30:00Z",
      description: "Main doors description",
      group_ids: [concert.id],
      location: "Main Hall",
      max_attendees: 50,
      name: "B Doors Detailed",
    });
    await addListing(api, {
      date: "2026-10-10T18:00:00Z",
      description: "Hidden soundcheck",
      group_ids: [concert.id],
      hidden: true,
      location: "Backstage",
      max_attendees: 10,
      name: "Soundcheck VIP",
    });
    await addListing(api, {
      closes_at: "2020-01-01T00:00:00Z",
      date: "2026-10-10T17:00:00Z",
      description: "Closed early bird",
      group_ids: [concert.id],
      location: "Closed Box",
      max_attendees: 10,
      name: "Closed Early Bird",
    });
    await addListing(api, {
      date: "2026-10-10T16:00:00Z",
      description: "Merch voucher",
      group_ids: [concert.id],
      location: "Merch Stall",
      max_attendees: 10,
      name: "T-Shirt Voucher",
      purchase_only: true,
    });

    // Public group whose only open member is hidden falls back to its metadata.
    const hiddenMembersGroup = await createGroup(api, {
      name: "Members Only Tiers",
      show_hidden_listings: true,
    });
    await addListing(api, {
      description: "Hidden tier details",
      group_ids: [hiddenMembersGroup.id],
      hidden: true,
      location: "Vault",
      max_attendees: 20,
      name: "Secret Tier",
    });

    // Public group with only a daily listing keeps daily stored dates masked.
    const dailyGroup = await createGroup(api, { name: "Daily Pass Group" });
    await addListing(api, {
      date: "2026-11-11T11:00:00Z",
      group_ids: [dailyGroup.id],
      listing_type: "daily",
      location: "Park Gate",
      max_attendees: 20,
      name: "Day Entry",
    });

    const ics = await fetchFeed("/feeds/listings.ics");
    const blocks = veventBlocks(ics);
    expect(blocks).toHaveLength(3);

    const concertBlock = blocks.find((b) =>
      b.includes(`UID:group-${concert.id}@localhost`),
    );
    expectIncludesAll(concertBlock as string, [
      "SUMMARY:Autumn Concert",
      "DESCRIPTION:Main doors description",
      "DTSTART:20261010T193000Z",
      "LOCATION:Main Hall",
    ]);
    for (const ignored of [
      "Backstage",
      "Closed Box",
      "Merch Stall",
      "Late Room",
    ]) {
      expect(concertBlock).not.toContain(ignored);
    }

    const hiddenMembersBlock = blocks.find((b) =>
      b.includes(`UID:group-${hiddenMembersGroup.id}@localhost`),
    );
    expectIncludesAll(hiddenMembersBlock as string, [
      "SUMMARY:Members Only Tiers",
      "DESCRIPTION:Hidden tier details",
      "LOCATION:Vault",
    ]);
    expect(hiddenMembersBlock).not.toContain("DTSTART:");

    const dailyBlock = blocks.find((b) =>
      b.includes(`UID:group-${dailyGroup.id}@localhost`),
    );
    expectIncludesAll(dailyBlock as string, [
      "SUMMARY:Daily Pass Group",
      "LOCATION:Park Gate",
    ]);
    expect(dailyBlock).not.toContain("DTSTART:");
    expect(dailyBlock).not.toContain("20261111");

    const rss = await fetchFeed("/feeds/listings.rss");
    expect(rss.match(/<pubDate>/g)).toHaveLength(3);
    expectIncludesAll(rss, [
      "<title>Autumn Concert</title>",
      "Main doors description\nDate: Saturday 10 October 2026 at 19:30 UTC\nLocation: Main Hall",
      "<title>Members Only Tiers</title>",
      "Hidden tier details\nLocation: Vault",
      "<title>Daily Pass Group</title>",
      "Location: Park Gate",
    ]);
  });

  it("handles hidden, closed, purchase-only, hidden-child, multi-group, and package boundaries", async () => {
    const { api } = await openShop();

    // Closed-only and purchase-only regular groups are omitted.
    const closedGroup = await createGroup(api, { name: "Past Gig" });
    await addListing(api, {
      closes_at: "2020-01-01T00:00:00Z",
      date: "2026-08-01T19:00:00Z",
      group_ids: [closedGroup.id],
      max_attendees: 10,
      name: "Past Ticket",
    });
    const merchGroup = await createGroup(api, { name: "Merch Table" });
    await addListing(api, {
      group_ids: [merchGroup.id],
      max_attendees: 10,
      name: "Tote Bag",
      purchase_only: true,
    });

    // Closed normal member + open hidden child: classification must still drop the group.
    const hiddenChildGroup = await createGroup(api, {
      name: "Closed With Hidden Add-on",
      show_hidden_listings: true,
    });
    await addListing(api, {
      closes_at: "2020-01-01T00:00:00Z",
      group_ids: [hiddenChildGroup.id],
      max_attendees: 10,
      name: "Closed Main",
    });
    const hiddenChild = await addListing(api, {
      group_ids: [hiddenChildGroup.id],
      hidden: true,
      max_attendees: 10,
      name: "Hidden Add-on",
    });
    const externalParent = await addListing(api, {
      child_listing_ids: [hiddenChild.id],
      max_attendees: 10,
      name: "External Parent",
    });

    // Hidden group is omitted; its non-hidden member stays standalone.
    const hiddenGroup = await createGroup(api, {
      hidden: true,
      name: "Internal Grouping",
    });
    const hiddenGroupListing = await addListing(api, {
      group_ids: [hiddenGroup.id],
      max_attendees: 20,
      name: "Standalone In Hidden Group",
    });

    // Listing in both a hidden group and a syndicated public group is covered by the public group.
    const publicGroup = await createGroup(api, { name: "Public Showcase" });
    const sharedMember = await addListing(api, {
      group_ids: [hiddenGroup.id, publicGroup.id],
      max_attendees: 20,
      name: "Shared Tier",
    });

    // Open package, concealed package, and unbookable broken package.
    const openPkg = await createGroup(api, {
      is_package: true,
      name: "Weekend Package",
    });
    const openPkgMember = await addListing(api, {
      date: "2026-12-05T19:00:00Z",
      description: "Friday night pass",
      group_ids: [openPkg.id],
      location: "Festival Tent",
      max_attendees: 20,
      name: "Friday Pass",
    });
    const concealedPkg = await createGroup(api, {
      description: "Mystery bundle",
      hide_package_listings: true,
      is_package: true,
      name: "Mystery Package",
    });
    const concealedMember = await addListing(api, {
      date: "2026-12-06T20:00:00Z",
      description: "Concealed member text",
      group_ids: [concealedPkg.id],
      location: "Secret Barn",
      max_attendees: 20,
      name: "Concealed Item",
    });
    const brokenPkg = await createGroup(api, {
      is_package: true,
      name: "Broken Bundle",
    });
    const survivingMember = await addListing(api, {
      group_ids: [brokenPkg.id],
      max_attendees: 20,
      name: "Surviving Member",
    });
    const inactiveMember = await addListing(api, {
      group_ids: [brokenPkg.id],
      max_attendees: 20,
      name: "Inactive Member",
    });
    expect(
      (
        await api.post(
          `/api/admin/listings/${inactiveMember.id}/deactivate`,
          {},
        )
      ).status,
    ).toBe(200);

    const ics = await fetchFeed("/feeds/listings.ics");
    const blocks = veventBlocks(ics);
    expect(blocks).toHaveLength(6);

    expectIncludesAll(ics, [
      `UID:listing-${externalParent.id}@localhost`,
      `UID:listing-${hiddenGroupListing.id}@localhost`,
      `UID:group-${publicGroup.id}@localhost`,
      `UID:package-${openPkg.id}@localhost`,
      "DTSTART:20261205T190000Z",
      "LOCATION:Festival Tent",
      "DESCRIPTION:Friday night pass",
      `UID:package-${concealedPkg.id}@localhost`,
      "DESCRIPTION:Mystery bundle",
      `UID:listing-${survivingMember.id}@localhost`,
    ]);

    const concealedBlock = blocks.find((b) =>
      b.includes(`UID:package-${concealedPkg.id}@localhost`),
    );
    expect(concealedBlock).not.toContain("DTSTART:");
    expect(concealedBlock).not.toContain("LOCATION:");
    expect(concealedBlock).not.toContain("Secret Barn");
    expect(concealedBlock).not.toContain("Concealed member text");

    for (const absent of [
      "Past Gig",
      "Past Ticket",
      "Merch Table",
      "Tote Bag",
      "Closed With Hidden Add-on",
      "Internal Grouping",
      "Shared Tier",
      `/ticket/${sharedMember.slug}`,
      "Friday Pass",
      `/ticket/${openPkgMember.slug}`,
      "Concealed Item",
      `/ticket/${concealedMember.slug}`,
      "Broken Bundle",
      "Inactive Member",
    ]) {
      expect(ics).not.toContain(absent);
    }

    const rss = await fetchFeed("/feeds/listings.rss");
    expect(rss.match(/<item>/g)).toHaveLength(6);
    expect(rss.match(/<pubDate>/g)).toHaveLength(6);
    expectIncludesAll(rss, [
      "<title>Weekend Package</title>",
      "Friday night pass\nDate: Saturday 5 December 2026 at 19:00 UTC\nLocation: Festival Tent",
      "<title>Mystery Package</title>",
      "<description>Mystery bundle</description>",
    ]);
    expect(rss).not.toContain("Secret Barn");
    expect(rss).not.toContain("Closed With Hidden Add-on");
  });
});
