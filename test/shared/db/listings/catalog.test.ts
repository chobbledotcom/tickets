import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  catalogListingsPart,
  getListingPickerNames,
  listingOfferFlagsPart,
} from "#db/listings/catalog.ts";
import { settings } from "#db/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createHiddenPackageGroup } from "#test-utils/db-helpers/groups.ts";
import {
  createTestListing,
  deactivateTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { makeParent } from "#test-utils/parents.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

const widgetListings = () => readTestPart(catalogListingsPart());

describeWithEnv("db > listing catalog", { db: true }, () => {
  it("reads offer flags and picker names", async () => {
    const listing = await createTestListing({
      hidden: true,
      monthsPerUnit: 3,
      name: "Picker listing",
      purchaseOnly: true,
    });

    expect(await readTestPart(listingOfferFlagsPart(listing.id))).toEqual({
      active: true,
      assignBuiltSite: false,
      hidden: true,
      monthsPerUnit: 3,
      purchaseOnly: true,
    });
    expect(await readTestPart(listingOfferFlagsPart(listing.id + 1))).toBe(
      undefined,
    );
    expect(await getListingPickerNames()).toEqual(
      new Map([
        [
          listing.id,
          {
            active: true,
            assignBuiltSite: false,
            hidden: true,
            monthsPerUnit: 3,
            name: "Picker listing",
            purchaseOnly: true,
          },
        ],
      ]),
    );
  });

  it("lists visible package members but omits hidden and inactive listings", async () => {
    const group = await createHiddenPackageGroup("Concealing package");
    const member = await createTestListing({
      groupId: group.id,
      name: "Independent member",
      unitPrice: 1234,
    });
    await createTestListing({ hidden: true, name: "Hidden listing" });
    const inactive = await createTestListing({ name: "Inactive listing" });
    await deactivateTestListing(inactive.id);

    expect(await widgetListings()).toEqual([
      {
        active: true,
        canPayMore: false,
        customisableDays: false,
        hidden: false,
        id: member.id,
        listingType: "standard",
        name: "Independent member",
        slug: member.slug,
        unitPrice: 1234,
      },
    ]);
  });

  it("applies a hidden listing default to inherited listings", async () => {
    await settings.update.listingDefaults({ hidden: true });
    await createTestListing({
      hidden: false,
      name: "Inherits hidden",
      useDefaults: true,
    });

    expect(await widgetListings()).toEqual([]);
  });

  it("applies a visible listing default without exposing renewal tiers", async () => {
    await settings.update.listingDefaults({ hidden: false });
    const visible = await createTestListing({
      hidden: true,
      name: "Inherits visible",
      useDefaults: true,
    });
    await createTestListing({
      hidden: true,
      monthsPerUnit: 12,
      name: "Renewal tier",
      purchaseOnly: true,
      useDefaults: true,
    });

    expect((await widgetListings()).map((listing) => listing.id)).toEqual([
      visible.id,
    ]);
  });

  it("omits a required child unless it can be booked alone", async () => {
    const { parent } = await makeParent({
      children: [{ name: "Required child" }],
      parent: { name: "Parent" },
    });

    expect((await widgetListings()).map((listing) => listing.id)).toEqual([
      parent.id,
    ]);
  });
});

describeWithEnv(
  "db > listing catalog > built-site plan",
  { db: true, env: { CAN_BUILD_SITES: "true" } },
  () => {
    it("never offers a built-site plan to the external order widget", async () => {
      await createTestListing({
        assignBuiltSite: true,
        initialSiteMonths: 3,
        name: "Site plan",
      });

      expect((await widgetListings()).map((listing) => listing.name)).toEqual(
        [],
      );
    });
  },
);
