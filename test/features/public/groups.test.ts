/**
 * Public group loading: which slugs sell a whole package, and what a cart URL
 * costs to resolve. A cart may name a lot of packages, so resolving them must
 * cost the same handful of database calls whether the visitor asks for one or
 * ten — Bunny stops an edge request after 50 subrequests.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { groups } from "#db/groups.ts";
import { invalidateListingsCache } from "#db/listings/records.ts";
import {
  handleGroupTicket,
  loadBookablePackageBySlug,
  loadCartPackagesBySlugs,
} from "#features/public/groups.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { mockRequest } from "#test-utils/request.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";
import type { Group } from "#types";

/** One group lookup and one batch for members, prices and holidays. */
const CART_CALL_LIMIT = 2;

/** A package group with `memberCount` bookable members. */
const packageWithMembers = async (
  name: string,
  memberCount: number,
): Promise<Group> => {
  const group = await createTestGroup({ isPackage: true, name });
  for (let index = 0; index < memberCount; index++) {
    await createTestListing({
      groupId: group.id,
      maxAttendees: 10,
      name: `${name} member ${index}`,
      unitPrice: 500,
    });
  }
  return group;
};

/** Build `count` complete packages and return their slugs. */
const packageSlugs = async (
  label: string,
  count: number,
): Promise<string[]> => {
  const slugs: string[] = [];
  for (let index = 0; index < count; index++) {
    const group = await packageWithMembers(`${label} package ${index}`, 1);
    slugs.push(group.slug);
  }
  return slugs;
};

/** Resolve the slugs from cold caches, under a hard database-call allowance. */
const coldCartCalls = (slugs: string[]): Promise<number> => {
  groups.invalidate();
  invalidateListingsCache();
  return withRequestContext(() =>
    countDatabaseCalls(CART_CALL_LIMIT, () => loadCartPackagesBySlugs(slugs)),
  );
};

describeWithEnv("public package slug loading", { db: true }, () => {
  it("sells a package whose whole bundle still fits in one cold read", async () => {
    const group = await packageWithMembers("Bookable bundle", 1);
    groups.invalidate();
    invalidateListingsCache();

    await withRequestContext(async () => {
      const calls = await countDatabaseCalls(1, async () => {
        const loaded = await loadBookablePackageBySlug(group.slug);
        expect(loaded).not.toBeNull();
        expect(loaded?.group.id).toBe(group.id);
        expect(loaded?.listings).toHaveLength(1);
      });
      expect(calls).toBe(1);
    });
  });

  it("returns null for a missing or sold-out package slug", async () => {
    const group = await createTestGroup({
      isPackage: true,
      name: "Full bundle",
    });
    await createTestListing({
      groupId: group.id,
      maxAttendees: 0,
      name: "Full member",
    });

    await withRequestContext(async () => {
      expect(await loadBookablePackageBySlug("missing-bundle")).toBeNull();
      expect(await loadBookablePackageBySlug(group.slug)).toBeNull();
    });
  });

  it("does not sell a plain group as a package", async () => {
    const group = await createTestGroup({ name: "Plain group" });
    await createTestListing({
      groupId: group.id,
      maxAttendees: 10,
      name: "Plain member",
    });

    expect(await loadBookablePackageBySlug(group.slug)).toBeNull();
  });

  it("does not sell a package with no members", async () => {
    const group = await packageWithMembers("Empty bundle", 0);

    expect(await loadBookablePackageBySlug(group.slug)).toBeNull();
  });

  it("still shows a plain group whose members cannot be booked", async () => {
    const group = await createTestGroup({ name: "Sold out group" });
    const listing = await createTestListing({
      groupId: group.id,
      maxAttendees: 0,
      name: "Sold out member",
    });
    expect(listing.maxAttendees).toBe(0);

    const response = await handleGroupTicket(
      mockRequest(`/ticket/${group.slug}`),
      group,
    );
    expect(response.status).toBe(200);
  });
});

describeWithEnv("cart package resolution", { db: true }, () => {
  it("resolves every package it was asked for", async () => {
    const slugs = await packageSlugs("Resolved", 3);

    const resolved = await loadCartPackagesBySlugs(slugs);
    expect(resolved.every((pkg) => pkg !== null)).toBe(true);
    expect(resolved.map((pkg) => pkg?.group.slug)).toEqual(slugs);
  });

  it("resolves a cart holding a single package", async () => {
    const slugs = await packageSlugs("Alone", 1);

    const resolved = await loadCartPackagesBySlugs(slugs);
    expect(resolved.map((pkg) => pkg?.group.slug)).toEqual(slugs);
  });

  it("drops a package whose member was deactivated", async () => {
    const group = await packageWithMembers("Broken bundle", 2);
    const [loaded] = await loadCartPackagesBySlugs([group.slug]);
    if (!loaded) throw new Error("The complete package did not resolve");
    const [firstMember] = loaded.listings;
    if (!firstMember) throw new Error("The package has no members to drop");
    await deactivateTestListing(firstMember.id);

    expect(await loadCartPackagesBySlugs([group.slug])).toEqual([null]);
  });

  it("drops a package with no members at all", async () => {
    const group = await packageWithMembers("Nothing to sell", 0);

    expect(await loadCartPackagesBySlugs([group.slug])).toEqual([null]);
  });

  it("costs the same reads for ten packages as for two", async () => {
    const two = await packageSlugs("Small", 2);
    const ten = await packageSlugs("Large", 10);

    expect(await coldCartCalls(two)).toBe(CART_CALL_LIMIT);
    expect(await coldCartCalls(ten)).toBe(CART_CALL_LIMIT);
  });

  it("costs one read when no slug names a package", async () => {
    const listing = await createTestListing({ name: "Not a package" });

    expect(await coldCartCalls([listing.slug, "unknown-slug"])).toBe(1);
  });
});
