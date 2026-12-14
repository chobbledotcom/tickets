import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { queryAll } from "#db/client.ts";
import {
  getGroupPackagePrices,
  getListingsByGroupId,
  groups,
} from "#db/groups.ts";
import { getStoredListingWithCount } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { requireValue } from "#shared/required-value.ts";
import { activityMessages } from "#test-utils/activity-log.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestGroup,
  getTestPackagePrices,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";
import type { Group } from "#types";

/** The group a duplicate created, found by the name the test gave it. */
const duplicatedGroupNamed = async (name: string): Promise<Group> =>
  requireValue(
    (await groups.getAll()).find((group) => group.name === name),
    `The duplicated group "${name}" is missing`,
  );

describeWithEnv("Group actions — duplicate", { db: true }, () => {
  describe("POST /admin/groups/:id/duplicate", () => {
    it("syncs listing_prices for cloned listings", async () => {
      // Clones are inserted via insertStatement in a batch (bypassing the
      // listingsTable wrapper), so the duplicate flow must sync their price rows.
      const group = await createTestGroup({ name: "Priced Source" });
      await createTestListing({
        groupId: group.id,
        name: "Priced Item",
        unitPrice: 850,
      });

      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        {
          nameFind: "Priced",
          nameReplace: "Cloned",
          newName: "Priced Copy",
        },
      );
      expect(response.status).toBe(302);
      // A clean duplicate reports plain success — no dropped-children caveat —
      // and logs the copy against the source group.
      expectFlash(
        response,
        "Duplicated 'Priced Source' to 'Priced Copy' (x1 listings)",
      );
      assertArrayIncludes(await activityMessages(), [
        "Group 'Priced Source' duplicated to 'Priced Copy' with x1 listings",
      ]);

      const newGroup = (await groups.getAll()).find(
        (g) => g.name === "Priced Copy",
      )!;
      const clone = (await getListingsByGroupId(newGroup.id))[0]!;
      const rows = await queryAll<{ price_type: string; unit_price: number }>(
        sql`SELECT price_type, unit_price FROM listing_prices WHERE listing_id = ${clone.id}`,
      );
      expect(rows).toEqual([{ price_type: "base", unit_price: 850 }]);
    });

    it("clones a use-defaults listing from its stored values, not inherited defaults", async () => {
      // A Hidden=Yes default is live while we duplicate the group.
      await settings.update.listingDefaults({ hidden: true });
      const group = await createTestGroup({ name: "Inherits" });
      await createTestListing({
        groupId: group.id,
        hidden: false,
        name: "Inheriting member",
        useDefaults: true,
      });

      await adminFormPost(`/admin/groups/${group.id}/duplicate`, {
        nameFind: "Inheriting",
        nameReplace: "Cloned",
        newName: "Inherits copy",
      });

      const newGroup = (await groups.getAll()).find(
        (g) => g.name === "Inherits copy",
      )!;
      const clone = (await getListingsByGroupId(newGroup.id))[0]!;
      // The clone's OWN stored hidden is the source's stored false, not the
      // Hidden=Yes default — so clearing the default later won't strand it.
      expect((await getStoredListingWithCount(clone.id))?.hidden).toBe(false);
    });

    it("copies dates verbatim when no date replacement is given", async () => {
      // The Cucumber story `catalogue.copy-keeps-name-and-date-when-no-replacements`
      // proves the actor-facing claim through the rendered form. This direct
      // test stays for the date-arithmetic contract: the empty-date-replacement
      // branch must leave the stored ISO unchanged, byte for byte — a property
      // a story asserting only the day cannot pin down (the time-of-day depends
      // on timezone/DST).
      const group = await createTestGroup({ name: "Verbatim" });
      const sourceListing = await createTestListing({
        date: "2026-05-01T10:00",
        groupId: group.id,
        name: "Untouched",
      });

      // A name replacement is still required — names are unique, so a clone may
      // not keep the source's name — but an empty date replacement leaves the
      // date verbatim.
      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        {
          dateFind: "",
          dateReplace: "",
          nameFind: "Untouched",
          nameReplace: "Renamed",
          newName: "Verbatim Copy",
        },
      );

      expect(response.status).toBe(302);
      const newGroup = await duplicatedGroupNamed("Verbatim Copy");
      const newListings = await getListingsByGroupId(newGroup.id);
      expect(newListings[0]!.name).toBe("Renamed");
      expect(newListings[0]!.date).toBe(sourceListing.date);
    });

    it("shifts cloned listing dates by the given day offset", async () => {
      // The Cucumber story `catalogue.copy-creates-independent-group` proves the
      // actor-facing claim through the rendered form, but Cucumber runs do not
      // feed the deterministic coverage gate. This direct test pins the
      // non-empty `dateFind`/`dateReplace` branch of
      // `handleDuplicateGroupPost` — `computeDayOffset` → `shiftUtcIsoByDays`
      // — so a regression that ignored the submitted date shift would fail here.
      const group = await createTestGroup({ name: "Shift Src" });
      const source = await createTestListing({
        date: "2026-04-16T09:00",
        groupId: group.id,
        name: "Shift Me",
      });

      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        {
          dateFind: "2026-04-16",
          dateReplace: "2026-04-23",
          nameFind: "Shift",
          nameReplace: "Moved",
          newName: "Shift Copy",
        },
      );

      expect(response.status).toBe(302);
      const newGroup = await duplicatedGroupNamed("Shift Copy");
      const clone = (await getListingsByGroupId(newGroup.id))[0]!;
      expect(clone.name).toBe("Moved Me");
      // 7 days forward, same time-of-day — the stored date is the shifted
      // UTC ISO, not the source's unchanged value.
      expect(clone.date).toBe("2026-04-23T09:00:00.000Z");
      expect(clone.date).not.toBe(source.date);
    });

    for (const size of [0, 1, 40]) {
      it(`copies ${size} listings within the same request budget`, async () => {
        const group = await createTestGroup({ name: "Programme" });
        const names = Array.from({ length: size }, (_, i) => `Morning ${i}`);
        for (const name of names) {
          await createTestListing({ groupId: group.id, name });
        }
        const path = `/admin/groups/${group.id}/duplicate`;
        const { calls, result } = await measureWarmRequest(
          () => adminGet(path),
          () =>
            adminFormPost(path, {
              nameFind: "Morning",
              nameReplace: "Evening",
              newName: "Evening programme",
            }),
        );
        expect(result.response.status).toBe(302);
        const copy = await duplicatedGroupNamed("Evening programme");
        const members = await getListingsByGroupId(copy.id);
        expect(members.map((member) => member.name).toSorted()).toEqual(
          names.map((name) => name.replace("Morning", "Evening")).toSorted(),
        );
        const slugs = [copy.slug, ...members.map((member) => member.slug)];
        expect(new Set(slugs).size).toBe(size + 1);
        expect(calls).toBeGreaterThan(0);
        expect(calls).toBeLessThanOrEqual(40);
      });
    }

    it("copies the package flag, hide option, and remapped member overrides", async () => {
      const { getGroupDayPrices, getListingDayPrices } = await import(
        "#db/listing-prices.ts"
      );
      const group = await createTestGroup({
        isPackage: true,
        name: "Pkg Source",
      });
      const listing = await createTestListing({
        customisableDays: true,
        dayPrices: { 1: 1000, 2: 1800 },
        durationDays: 2,
        groupId: group.id,
        listingType: "daily",
        maxQuantity: 4,
        name: "Member",
        unitPrice: 1000,
      });
      // Set a package price override + quantity + per-day override + hide flag
      // on the source group.
      await adminFormPost(`/admin/groups/${group.id}/edit`, {
        description: "",
        hidePackageListings: "1",
        isPackage: "1",
        maxAttendees: "0",
        name: "Pkg Source",
        [`packageDayPrice${listing.id}Days2`]: "9.00",
        [`packagePrice${listing.id}`]: "30.00",
        [`packageQty${listing.id}`]: "4",
        slug: group.slug,
        termsAndConditions: "",
      });

      const { response } = await adminFormPost(
        `/admin/groups/${group.id}/duplicate`,
        {
          nameFind: "Member",
          nameReplace: "Cloned Member",
          newName: "Pkg Copy",
        },
      );
      expect(response.status).toBe(302);

      const newGroup = (await groups.getAll()).find(
        (g) => g.name === "Pkg Copy",
      )!;
      expect(newGroup.isPackage).toBe(true);
      expect(newGroup.hidePackageListings).toBe(true);
      const newListing = (await getListingsByGroupId(newGroup.id))[0]!;
      expect(newListing.id).not.toBe(listing.id);
      // The clone keeps its OWN per-day-count prices: they are no longer a
      // listings column, so the duplicate carries them through as day_count rows.
      expect(await getListingDayPrices(newListing.id)).toEqual({
        1: 1000,
        2: 1800,
      });
      const prices = await getTestPackagePrices(newGroup.id);
      expect(prices.get(newListing.id)).toBe(3000);
      const newRows = await getGroupPackagePrices(newGroup.id);
      expect(newRows[0]!.quantity).toBe(4);
      // The per-day override is rewritten under the NEW group id and clone id
      // (its price_id embeds the group), so the copy prices identically.
      const newDayPrices = await getGroupDayPrices(newGroup.id);
      expect(newDayPrices.get(newListing.id)?.get(2)).toBe(900);
      // The source override is untouched.
      const sourceRows = await getGroupPackagePrices(group.id);
      expect(sourceRows[0]!.packagePrice).toBe(3000);
      expect(sourceRows[0]!.quantity).toBe(4);
      expect((await getGroupDayPrices(group.id)).get(listing.id)?.get(2)).toBe(
        900,
      );
    });
  });
});
