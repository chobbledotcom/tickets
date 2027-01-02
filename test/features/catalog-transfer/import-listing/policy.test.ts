import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAllListings } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { importCatalog } from "#features/catalog-transfer/import.ts";
import { t } from "#i18n";
import { withAdminRole } from "#test-utils/admin-page-test.ts";
import { importCatalogAsOwner } from "#test-utils/catalog-import.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { featureSetting } from "#test-utils/settings.ts";

/** Import one listing that sets the protected settings and logistics. */
const importPolicy = (name: string, adminLevel: "editor" | "owner" = "owner") =>
  withAdminRole(adminLevel, () =>
    importCatalog({
      kind: "listing",
      listing: {
        maxAttendees: 5,
        name,
        useDefaults: true,
        usesLogistics: true,
        webhookUrl: "https://hooks.example.test/orders",
      },
      version: 1,
    }),
  );

const importPolicyListing = async (
  name: string,
  adminLevel?: "editor" | "owner",
) => {
  const result = await importPolicy(name, adminLevel);
  if (!result.ok) throw new Error(result.error);
  const listing = (await getAllListings()).find((row) => row.name === name);
  if (!listing) throw new Error("imported listing not found");
  return listing;
};

/** Whether a listing named `name` exists — the "nothing partially imported"
 *  probe for refused imports. */
const hasStoredListing = async (name: string): Promise<boolean> =>
  (await getAllListings()).some((row) => row.name === name);

describeWithEnv("catalog import policy", { db: true }, () => {
  it("an editor import that sets protected listing settings is refused", async () => {
    settings.setForTest(featureSetting("logistics"));
    const result = await importPolicy("Editor policy", "editor");

    expect([result, await hasStoredListing("Editor policy")]).toEqual([
      { error: "editors cannot set useDefaults", ok: false },
      false,
    ]);
  });

  it("an owner keeps protected listing settings", async () => {
    settings.setForTest(featureSetting("logistics"));
    const listing = await importPolicyListing("Owner policy", "owner");

    expect(listing.webhookUrl).toBe("https://hooks.example.test/orders");
    expect(listing.useDefaults).toBe(true);
  });

  it("a logistics import is refused while the feature is off", async () => {
    expect([
      await importPolicy("No logistics", "owner"),
      await hasStoredListing("No logistics"),
    ]).toEqual([
      { error: "usesLogistics needs logistics turned on", ok: false },
      false,
    ]);
  });

  it("logistics remains required when the feature is enabled", async () => {
    settings.setForTest(featureSetting("logistics"));
    expect((await importPolicyListing("With logistics")).usesLogistics).toBe(
      true,
    );
  });

  it("refuses a listing import that assigns a built site", async () => {
    const result = await importCatalogAsOwner({
      kind: "listing",
      listing: {
        assignBuiltSite: true,
        initialSiteMonths: 12,
        maxAttendees: 5,
        name: "Refused Plan",
      },
      version: 1,
    });

    expect(result).toEqual({
      error: t("catalog_transfer.site_plan_listing_refused", {
        name: "Refused Plan",
      }),
      ok: false,
    });
    expect(await hasStoredListing("Refused Plan")).toBe(false);
  });

  it("refuses a built-site plan import even with the builder configured", async () => {
    using _env = withEnv({ CAN_BUILD_SITES: "true" });

    expect(
      await importCatalogAsOwner({
        kind: "listing",
        listing: {
          assignBuiltSite: true,
          maxAttendees: 5,
          name: "Builder Plan",
        },
        version: 1,
      }),
    ).toEqual({
      error: t("catalog_transfer.site_plan_listing_refused", {
        name: "Builder Plan",
      }),
      ok: false,
    });
  });
});
