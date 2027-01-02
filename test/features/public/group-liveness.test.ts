import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { groups } from "#db/groups.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { invalidateListingsCache } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { linkGroupImage, makeImage } from "#test-utils/admin-images.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { expectOneListingRead } from "#test-utils/public/page-reads.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { enablePublicApi, enablePublicSite } from "#test-utils/settings.ts";

const recordPublicPage = async (
  path: string,
  names: string[],
): Promise<string[]> => {
  await enablePublicSite();
  groups.invalidate();
  invalidateListingsCache();
  const seen: string[] = [];
  const restore = recordQueries(seen);
  try {
    const result = await createApp(inProcess).get(path);
    expect(result.status).toBe(200);
    expectIncludesAll(result.html, names);
  } finally {
    restore();
  }
  return seen;
};

const recordListingsPage = (names: string[]): Promise<string[]> =>
  recordPublicPage("/listings", names);

const packagePriceReads = (seen: readonly string[]) =>
  seen
    .join(" | ")
    .match(
      /SELECT groupListing\.group_id AS groupId, groupListing\.listing_id AS listingId,/g,
    ) ?? [];

const expectGroupQr = async (group: { slug: string }, status: number) => {
  const result = await createApp(inProcess).get(`/ticket/${group.slug}/qr`);
  expect(result.status).toBe(status);
  if (status === 200) expect(result.html).toContain("<svg");
};

const addGroupPageFixtures = async (
  kind: "group" | "package",
  start: number,
  count: number,
): Promise<string[]> => {
  const names = Array.from(
    { length: count },
    (_, offset) => `Query ${kind} ${start + offset}`,
  );
  for (const [offset, name] of names.entries()) {
    const group = await createTestGroup({
      isPackage: kind === "package",
      name,
      slug: `query-${kind}-${start + offset}`,
    });
    await createTestListing({
      groupId: group.id,
      name: `${kind} listing ${start + offset}`,
    });
  }
  return names;
};

const recordGroupPageQueries = async (
  kind: "group" | "package",
  start: number,
  count: number,
): Promise<string[]> => {
  const names = await addGroupPageFixtures(kind, start, count);
  return recordListingsPage(names);
};

describeWithEnv(
  "public group query scaling",
  { db: true, triggers: true },
  () => {
    it("checks all regular groups with one batched classification", async () => {
      const firstNames = await addGroupPageFixtures("group", 0, 1);
      await recordListingsPage(firstNames);
      const first = await recordListingsPage(firstNames);
      const seen = await recordGroupPageQueries("group", 1, 3);

      const statements = seen.join(" | ");
      const edgeReads = statements.match(/FROM listing_parents[^|]*ORDER BY/g);
      const singleGroupMembers = seen.filter((sql) =>
        sql.includes(
          "listing.id IN (SELECT listing_id FROM group_listings WHERE group_id = ?)",
        ),
      );

      expect(edgeReads).toHaveLength(1);
      expect(statements).not.toContain("SELECT child_listing_id AS key_id");
      expectOneListingRead(seen);
      expect(singleGroupMembers.length).toBe(0);
      expect(seen.length).toBe(first.length);
    });

    it("classifies each listing once for the listings page", async () => {
      const names = await addGroupPageFixtures("group", 40, 2);
      const seen = await recordListingsPage(names);

      // One classification covers the regular members and the page's listing
      // cards together, so the child gate and the shared capacity read run
      // once for the whole page instead of once per surface.
      const childGateReads = seen
        .join(" | ")
        .match(/SELECT DISTINCT listingParent\.child_listing_id/g);
      const sharedCapacityReads = seen.filter((sql) =>
        sql.includes(
          "SELECT groupRow.id AS id, groupRow.max_attendees AS maxAttendees",
        ),
      );
      expect(childGateReads).toHaveLength(1);
      expect(sharedCapacityReads.length).toBe(1);
      const membership = seen.filter((sql) =>
        sql.includes("SELECT listing_id AS key_id, group_id AS value_id"),
      );
      expect(membership.length).toBe(1);
      expect(membership[0]).toContain("attribute_option_links");
    });

    it("reads a cold API catalogue once and rechecks package members on a warm hit", async () => {
      await enablePublicApi();
      const group = await createTestGroup({
        isPackage: true,
        name: "Week pass",
      });
      const member = await createTestListing({
        groupId: group.id,
        hidden: true,
      });
      const path = "/api/listings";
      expectOneListingRead(await recordPublicPage(path, [group.slug]));
      const read = async () => {
        const result = await createApp(inProcess).get(path);
        expect(result.status).toBe(200);
        return JSON.parse(result.html).packages;
      };
      expect(await read()).toEqual([
        expect.objectContaining({ slug: group.slug }),
      ]);
      // A peer can deactivate a member without a local cache flush.
      await rawDbClient().execute({
        args: [member.id],
        sql: "UPDATE listings SET active = 0 WHERE id = ?",
      });
      expect(await read()).toEqual([]);
    });

    it("reads a shared group member once in both feeds", async () => {
      const first = await createTestGroup({ name: "Early entry" });
      const second = await createTestGroup({ name: "Day entry" });
      await createTestListing({
        groupIds: [first.id, second.id],
        name: "Shared seat",
      });
      for (const path of ["/feeds/listings.rss", "/feeds/listings.ics"]) {
        const seen = await recordPublicPage(path, [first.slug, second.slug]);
        expectOneListingRead(seen);
      }
    });

    it("reuses package members on the order page", async () => {
      await settings.update.orderEnabled(true);
      const names = await addGroupPageFixtures("package", 20, 1);
      const seen = await recordPublicPage("/order", names);

      expectOneListingRead(seen);
      expect(packagePriceReads(seen)).toHaveLength(1);
    });

    it("reuses package members for a date-filtered listings page", async () => {
      const names = await addGroupPageFixtures("package", 30, 1);
      const seen = await recordPublicPage("/listings?date=2030-01-01", names);

      expectOneListingRead(seen);
    });

    it("projects a shared listing once before mapping it to each group", async () => {
      const names = ["Shared group 1", "Shared group 2", "Shared group 3"];
      const groupIds: number[] = [];
      for (const [index, name] of names.entries()) {
        const group = await createTestGroup({
          name,
          slug: `shared-query-group-${index}`,
        });
        groupIds.push(group.id);
      }
      await createTestListing({
        groupIds,
        name: "One shared listing",
      });

      const seen = await recordListingsPage(names);
      expectOneListingRead(seen);
    });

    it("checks all packages with one shared set of package reads", async () => {
      const firstNames = await addGroupPageFixtures("package", 0, 1);
      await recordListingsPage(firstNames);
      const first = await recordListingsPage(firstNames);
      const seen = await recordGroupPageQueries("package", 1, 3);

      const packageRows = packagePriceReads(seen);
      const onePackageIds = seen.filter((sql) =>
        sql.startsWith(
          "SELECT listing_id AS id FROM group_listings WHERE group_id = ?",
        ),
      );
      expect(packageRows.length).toBe(1);
      expect(onePackageIds.length).toBe(0);
      expect(seen.length).toBe(first.length);
    });

    it("loads gallery group card images in the catalog batch", async () => {
      await settings.update.listingMode("image");
      const group = await createTestGroup({
        name: "Gallery Group",
        slug: "gallery-group",
      });
      await createTestListing({
        groupId: group.id,
        name: "Gallery Listing",
      });
      const image = await makeImage("Group Cover");
      await linkGroupImage(image.id, group.id);

      const seen = await recordListingsPage([
        "Gallery Group",
        image.filenameThumb,
      ]);
      const imageBatches = seen.filter(
        (entry) =>
          entry.startsWith("batch[") &&
          entry.includes("FROM groups AS groupRow") &&
          entry.includes("image_uses"),
      );
      expect(imageBatches).toHaveLength(1);
    });
  },
);

describeWithEnv("public regular group liveness", { db: true }, () => {
  it("a visible group stays live when its listing is hidden", async () => {
    const group = await createTestGroup({ name: "Visible group" });
    await createTestListing({
      groupId: group.id,
      hidden: true,
      name: "Hidden listing",
    });

    await expectGroupQr(group, 200);
  });

  it("a group that opts out drops a hidden member from its buyer-visible members", async () => {
    const group = await createTestGroup({
      name: "Surf Society",
      showHiddenListings: false,
    });
    const publicTier = await createTestListing({
      groupId: group.id,
      name: "Surf Beach Trip",
    });
    const hiddenTier = await createTestListing({
      groupId: group.id,
      hidden: true,
      name: "Surf Society Tier",
    });

    const html = await assertPublicHtml(
      `/ticket/${group.slug}`,
      `name="quantity${publicTier.id}"`,
    );
    expect(html).not.toContain(`name="quantity${hiddenTier.id}"`);
    expect(html).not.toContain(hiddenTier.name);
  });

  it("a group that opts out stays live on its public tiers", async () => {
    const group = await createTestGroup({
      name: "Mixed group",
      showHiddenListings: false,
    });
    await createTestListing({ groupId: group.id, name: "Public tier" });
    await createTestListing({
      groupId: group.id,
      hidden: true,
      name: "Hidden tier",
    });

    await expectGroupQr(group, 200);
  });

  it("a group with only an inactive listing has no booking page", async () => {
    const group = await createTestGroup({ name: "Inactive group" });
    const listing = await createTestListing({
      groupId: group.id,
      name: "Inactive listing",
    });
    await deactivateTestListing(listing.id);

    await expectGroupQr(group, 404);
  });

  it("a group that opts out and holds only hidden listings has no booking page", async () => {
    const group = await createTestGroup({
      name: "Hidden-only group",
      showHiddenListings: false,
    });
    await createTestListing({
      groupId: group.id,
      hidden: true,
      name: "Hidden-only listing",
    });

    await expectGroupQr(group, 404);
  });

  it("a group with only an add-on has no public booking page", async () => {
    const group = await createTestGroup({ name: "Add-on group" });
    const parent = await createTestListing({ name: "Parent" });
    const child = await createTestListing({
      groupId: group.id,
      name: "Add-on",
    });
    await listingChildren.setIds(parent.id, [child.id]);

    await expectGroupQr(group, 404);
  });

  it("a group with only a sold-out parent has no booking page", async () => {
    const group = await createTestGroup({ name: "Parent group" });
    const parent = await createTestListing({
      groupId: group.id,
      name: "Parent",
    });
    const child = await createTestListing({
      maxAttendees: 1,
      name: "Full add-on",
    });
    await createTestAttendee(
      child.id,
      child.slug,
      "Buyer",
      "buyer@example.com",
    );
    await listingChildren.setIds(parent.id, [child.id]);

    await expectGroupQr(group, 404);
  });
});

describeWithEnv("public package liveness", { db: true }, () => {
  it("an empty package has no booking page", async () => {
    const group = await createTestGroup({
      isPackage: true,
      name: "Empty package",
    });

    await expectGroupQr(group, 404);
  });

  it("a package keeps a hidden member in its bundle", async () => {
    const group = await createTestGroup({
      isPackage: true,
      name: "Backstage package",
      showHiddenListings: false,
    });
    await createTestListing({
      groupId: group.id,
      hidden: true,
      name: "Backstage tour",
    });

    await assertPublicHtml(`/ticket/${group.slug}`, "Backstage tour");
    await expectGroupQr(group, 200);
  });

  it("a package with an inactive member has no booking page", async () => {
    const group = await createTestGroup({
      isPackage: true,
      name: "Incomplete package",
    });
    await createTestListing({ groupId: group.id, name: "Active member" });
    const inactive = await createTestListing({
      groupId: group.id,
      name: "Inactive member",
    });
    await deactivateTestListing(inactive.id);

    await expectGroupQr(group, 404);
  });

  it("a package with no remaining capacity has no booking page", async () => {
    const group = await createTestGroup({
      isPackage: true,
      name: "Full package",
    });
    const member = await createTestListing({
      groupId: group.id,
      maxAttendees: 1,
      name: "Full member",
    });
    await createTestAttendee(
      member.id,
      member.slug,
      "Buyer",
      "full@example.com",
    );

    await expectGroupQr(group, 404);
  });

  it("keeps a package with an available daily member bookable under a date filter", async () => {
    await enablePublicSite();
    const group = await createTestGroup({
      isPackage: true,
      name: "Daily Bundle",
      slug: "daily-bundle",
    });
    await createDailyTestListing({
      groupId: group.id,
      maxAttendees: 5,
      name: "Available Day",
    });
    const date = new Date(Date.now() + 7 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const html = await assertPublicHtml(
      `/listings?date=${date}`,
      "Daily Bundle",
      `/ticket/${group.slug}`,
    );
    assert(!html.includes("Sold out"));
  });
});
