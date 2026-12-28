import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { hmacHash } from "#crypto/hashing.ts";
import { getDb } from "#db/client.ts";
import { assignListingsToGroup } from "#db/groups/membership/package-writes.ts";
import { getPackageDisplaysByIds } from "#db/groups/package-display.ts";
import { listingGroups } from "#db/groups/table.ts";
import {
  anyHiddenPackageGroup,
  anyListingInPackageGroup,
  getGroupBySlugIndex,
  getGroupPackagePrices,
  getListingsByGroupIds,
  groupPackagePricesPart,
  groups,
  isGroupSlugTaken,
  resetGroupListings,
  setGroupPackageMembers,
} from "#db/groups.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookAttendee } from "#test-utils/db-helpers/attendee-payments.ts";
import {
  groupWithListing,
  memberListing,
} from "#test-utils/db-helpers/group-capacity.ts";
import {
  createHiddenPackageGroup,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { runAndCountRoundTrips } from "#test-utils/query-log.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

describeWithEnv("db > groups", { db: true, triggers: true }, () => {
  describe("CRUD", () => {
    it("groups.table create, update, read, deleteById", async () => {
      const created = await createTestGroup({
        name: "DB Group",
        slug: "db-group",
      });

      const fetched = await records.groups.find(created.id);
      expect(fetched).not.toBeNull();
      expect(fetched?.name).toBe("DB Group");
      expect(fetched?.slug).toBe("db-group");

      const updated = await records.groups.update(created.id, {
        name: "DB Group Updated",
        termsAndConditions: "Terms",
      });
      expect(updated?.name).toBe("DB Group Updated");
      expect(updated?.termsAndConditions).toBe("Terms");

      await records.groups.remove(created.id);
      expect(await records.groups.find(created.id)).toBeNull();
    });

    it("getAllGroups returns decrypted groups ordered by id", async () => {
      const g1 = await createTestGroup({ name: "Group A", slug: "group-a" });
      const g2 = await createTestGroup({ name: "Group B", slug: "group-b" });
      const allGroups = await groups.getAll();
      expect(allGroups.length).toBe(2);
      expect(allGroups[0]?.id).toBe(g1.id);
      expect(allGroups[1]?.id).toBe(g2.id);
      expect(allGroups[0]?.name).toBe("Group A");
      expect(allGroups[1]?.name).toBe("Group B");
    });

    it("getGroupBySlugIndex returns group or null", async () => {
      const group = await createTestGroup({
        name: "Index Group",
        slug: "idx-group",
      });

      const found = await getGroupBySlugIndex(await hmacHash("idx-group"));
      expect(found?.slug).toBe(group.slug);
      expect(await getGroupBySlugIndex("missing")).toBeNull();
    });

    it("isGroupSlugTaken checks both groups and listings", async () => {
      const groupSlug = "taken-by-group";
      const created = await createTestGroup({
        name: "Taken",
        slug: groupSlug,
      });

      expect(await isGroupSlugTaken(groupSlug)).toBe(true);
      expect(await isGroupSlugTaken(groupSlug, created.id)).toBe(false);

      const listing = await createTestListing({ name: "Taken Listing" });
      expect(await isGroupSlugTaken(listing.slug)).toBe(true);
    });

    it("getListingsByGroupIds batches active members by group id", async () => {
      const populated = await createTestGroup({
        name: "Populated",
        slug: "batch-populated",
      });
      const empty = await createTestGroup({
        name: "Empty",
        slug: "batch-empty",
      });
      const active = await memberListing(populated, "Batch Active");
      const inactive = await memberListing(populated, "Batch Inactive");
      // A listing shared by both groups proves the join is resolved per group.
      const shared = await memberListing(populated, "Batch Shared");
      await assignListingsToGroup([shared.id], empty.id);
      await getDb().execute(
        sql`UPDATE listings SET active = 0 WHERE id = ${inactive.id}`,
      );
      const attendee = await bookAttendee(active, {
        email: "batch-a@example.com",
        name: "A",
        quantity: 3,
      });
      if (!attendee.success) throw new Error("Failed to create attendee");

      const byGroup = await getListingsByGroupIds(
        [populated.id, empty.id],
        true,
      );
      // The inactive member is dropped; the shared active one appears under both.
      expect(
        byGroup
          .get(populated.id)
          ?.map((l) => l.id)
          .sort(),
      ).toEqual([active.id, shared.id].sort((a, b) => a - b));
      expect(byGroup.get(empty.id)?.map((l) => l.id)).toEqual([shared.id]);
      // The active members come with their booked counts.
      const activeMember = byGroup
        .get(populated.id)
        ?.find((l) => l.id === active.id);
      expect(activeMember?.attendeeCount).toBe(3);
    });

    it("getListingsByGroupIds maps a memberless group to an empty list", async () => {
      const bare = await createTestGroup({ name: "Bare", slug: "batch-bare" });
      const byGroup = await getListingsByGroupIds([bare.id], true);
      expect(byGroup.get(bare.id)).toEqual([]);
      // No ids ⇒ empty map, no query.
      expect((await getListingsByGroupIds([], true)).size).toBe(0);
    });

    it("resetGroupListings removes every membership row", async () => {
      const { group, listing } = await groupWithListing(
        { name: "Reset Group", slug: "reset-group" },
        "Reset Listing",
      );
      await resetGroupListings(group.id);
      expect(await listingGroups.getIds(listing.id)).toEqual([]);
    });
  });

  describe("getPackageDisplaysByIds", () => {
    it("loads several package displays in one round trip", async () => {
      const pkg = await createTestGroup({
        isPackage: true,
        name: "Bundle",
        slug: "bundle-disp",
      });
      const hidden = await createHiddenPackageGroup("Hidden Bundle");
      const regular = await createTestGroup({
        name: "Regular",
        slug: "regular-disp",
      });
      const { roundTrips, value } = await runAndCountRoundTrips(() =>
        getPackageDisplaysByIds([
          pkg.id,
          hidden.id,
          regular.id,
          pkg.id,
          0,
          -1,
          987654,
        ]),
      );

      expect(roundTrips).toBe(1);
      expect(value).toEqual(
        new Map([
          [pkg.id, { hideListings: false, name: "Bundle" }],
          [hidden.id, { hideListings: true, name: "Hidden Bundle" }],
        ]),
      );
    });

    it("returns no displays when no ids are requested", async () => {
      const { roundTrips, value } = await runAndCountRoundTrips(() =>
        getPackageDisplaysByIds([]),
      );

      expect(roundTrips).toBe(0);
      expect(value).toEqual(new Map());
    });

    it("does not query for standalone package markers", async () => {
      const { roundTrips, value } = await runAndCountRoundTrips(() =>
        getPackageDisplaysByIds([0, 0, -1]),
      );

      expect(roundTrips).toBe(0);
      expect(value).toEqual(new Map());
    });

    it("reflects package changes after cache invalidation", async () => {
      const pkg = await createTestGroup({
        isPackage: true,
        name: "Changed Bundle",
        slug: "changed-bundle-disp",
      });
      expect((await getPackageDisplaysByIds([pkg.id])).get(pkg.id)).toEqual({
        hideListings: false,
        name: "Changed Bundle",
      });

      await records.groups.update(pkg.id, { hidePackageListings: true });

      expect((await getPackageDisplaysByIds([pkg.id])).get(pkg.id)).toEqual({
        hideListings: true,
        name: "Changed Bundle",
      });
    });
  });

  describe("anyListingInPackageGroup", () => {
    it("is false for empty input (no query)", async () => {
      expect(await anyListingInPackageGroup([])).toBe(false);
    });

    it("is true only for a member of a package group", async () => {
      const pkg = await createTestGroup({ isPackage: true, name: "Pkg" });
      const member = await createTestListing({ groupId: pkg.id, name: "Mem" });
      const regular = await createTestGroup({ name: "Reg" });
      const plain = await createTestListing({
        groupId: regular.id,
        name: "Pln",
      });

      expect(await anyListingInPackageGroup([member.id])).toBe(true);
      expect(await anyListingInPackageGroup([plain.id])).toBe(false);
    });
  });

  describe("anyHiddenPackageGroup", () => {
    it("is false for empty input (no query)", async () => {
      expect(await anyHiddenPackageGroup([])).toBe(false);
    });

    it("is true only for a package that hides its listings", async () => {
      const hidden = await createHiddenPackageGroup("Hidden Package Check");
      const plain = await createTestGroup({ name: "Plain Group Check" });
      // A package that shows its listings has nothing to conceal.
      const shown = await createTestGroup({
        isPackage: true,
        name: "Shown Package Check",
      });

      expect(await anyHiddenPackageGroup([hidden.id])).toBe(true);
      expect(await anyHiddenPackageGroup([plain.id])).toBe(false);
      expect(await anyHiddenPackageGroup([shown.id])).toBe(false);
    });
  });

  describe("groupPackagePricesPart", () => {
    it("returns an empty map for no group ids (no query)", async () => {
      const result = await readTestPart(groupPackagePricesPart([]));
      expect(result.size).toBe(0);
    });

    it("groups membership rows by group id in one query", async () => {
      const a = await createTestGroup({
        isPackage: true,
        name: "A",
        slug: "a",
      });
      const a1 = await createTestListing({ groupId: a.id, name: "A1" });
      const a2 = await createTestListing({ groupId: a.id, name: "A2" });
      const b = await createTestGroup({
        isPackage: true,
        name: "B",
        slug: "b",
      });
      const b1 = await createTestListing({ groupId: b.id, name: "B1" });
      await setGroupPackageMembers(a.id, [
        { listingId: a1.id, price: 100, quantity: 1 },
        { listingId: a2.id, price: 200, quantity: 3 },
      ]);
      await setGroupPackageMembers(b.id, [
        { listingId: b1.id, price: 500, quantity: 1 },
      ]);

      const result = await readTestPart(groupPackagePricesPart([a.id, b.id]));
      expect(result.get(a.id)?.length).toBe(2);
      expect(result.get(b.id)?.length).toBe(1);
      // Each row carries its override price for the right group.
      const a2Row = result.get(a.id)?.find((r) => r.listingId === a2.id);
      expect(a2Row?.packagePrice).toBe(200);
      expect(a2Row?.quantity).toBe(3);
    });
  });

  describe("package_price override states", () => {
    it("stores null (no override), 0 (free), and a positive override distinctly", async () => {
      const group = await createTestGroup({
        isPackage: true,
        name: "Tri",
        slug: "tri",
      });
      const none = await createTestListing({ groupId: group.id, name: "None" });
      const free = await createTestListing({ groupId: group.id, name: "Free" });
      const paid = await createTestListing({ groupId: group.id, name: "Paid" });
      await setGroupPackageMembers(group.id, [
        { listingId: none.id, price: null },
        { listingId: free.id, price: 0 },
        { listingId: paid.id, price: 1500 },
      ]);

      const rows = await getGroupPackagePrices(group.id);
      const priceOf = (id: number) =>
        rows.find((r) => r.listingId === id)?.packagePrice;
      // null and 0 are preserved as distinct values, not collapsed together.
      expect(priceOf(none.id)).toBeNull();
      expect(priceOf(free.id)).toBe(0);
      expect(priceOf(paid.id)).toBe(1500);
    });
  });
});
