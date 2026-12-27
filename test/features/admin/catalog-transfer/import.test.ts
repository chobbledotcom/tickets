import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute } from "#db/client.ts";
import { getListingsByGroupId } from "#db/groups.ts";
import { sql, sqlLiteral } from "#db/sql.ts";
import { importCatalog } from "#features/admin/catalog-transfer/import.ts";
import { t } from "#i18n";
import { sitePlanMemberError } from "#shared/package-membership.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { requireEntityImport } from "#test-utils/catalog-import.ts";
import { importRefusal } from "#test-utils/catalog-import-refusal.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createPlanListing } from "#test-utils/db-helpers/catalog-import-fixtures.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";

describeWithEnv("catalog group import", { db: true }, () => {
  it("creates a group with its named member", async () => {
    const member = await createTestListing({ name: "Group import member" });

    const result = await importCatalog({
      group: { name: "Imported group" },
      kind: "group",
      members: [{ listing: member.name }],
      version: 1,
    });

    expect(result).toEqual({
      ok: true,
      value: { id: expect.any(Number), kind: "group", name: "Imported group" },
    });
    if (!result.ok) throw new Error(result.error);
    expect(
      (await getListingsByGroupId(requireEntityImport(result).id)).map(
        (listing) => listing.id,
      ),
    ).toEqual([member.id]);
  });

  it("reports a missing group member", async () => {
    const result = await importCatalog({
      group: { name: "Missing member group" },
      kind: "group",
      members: [{ listing: "Missing group member" }],
      version: 1,
    });

    expect(result).toEqual({
      error:
        'No listing named "Missing group member" exists — it must already exist to import this reference.',
      ok: false,
    });
  });

  it("refuses a group name past the catalog length", async () => {
    const member = await createTestListing({ name: "Overlong import member" });
    const result = await importCatalog({
      group: { name: "G".repeat(251) },
      kind: "group",
      members: [{ listing: member.name }],
      version: 1,
    });

    expect(result).toEqual({
      error: "Name must be 250 characters or fewer",
      ok: false,
    });
  });

  it("refuses package values when importing an ordinary group", async () => {
    const member = await createTestListing({
      canPayMore: true,
      name: "Ordinary group member",
    });
    const cases: readonly (readonly [Record<string, unknown>, string[]])[] = [
      [
        { listing: member.name, packagePrice: 500, quantity: 2 },
        [
          "Only a package group can hold packagePrice, quantity",
          "Remove them or make the group a package.",
        ],
      ],
      // One value gets a message that says to remove it, not them.
      [
        { listing: member.name, packagePrice: 500 },
        [
          "Only a package group can hold packagePrice",
          "Remove it or make the group a package.",
        ],
      ],
    ];
    for (const [memberFields, parts] of cases) {
      const message = importRefusal(
        await importCatalog({
          group: { name: "Ordinary imported group" },
          kind: "group",
          members: [memberFields],
          version: 1,
        }),
      );
      expectIncludesAll(message, parts);
    }
  });

  it("rejects a package day override the member cannot offer", async () => {
    const member = await createTestListing({
      customisableDays: true,
      dayPrices: { 1: 1000, 2: 1800 },
      durationDays: 2,
      listingType: "daily",
      name: "Package day member",
    });
    const result = await importCatalog({
      group: { isPackage: true, name: "Package day group" },
      kind: "group",
      members: [{ dayPrices: { 5: 500 }, listing: member.name }],
      version: 1,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("The package import should be rejected");
    assertStringIncludes(
      result.error,
      `"Package day member" does not offer a 5-day booking, so it can't carry a package day-price override for it.`,
    );
  });
});

describeWithEnv("in-tx member validation", { db: true }, () => {
  it("rejects an import when a resolved member vanishes inside its transaction", async () => {
    const member = await createTestListing({
      customisableDays: true,
      dayPrices: { 1: 1000 },
      durationDays: 1,
      listingType: "daily",
      name: "Tx missing member",
    });
    await execute(
      sql`CREATE TRIGGER delete_member_after_group_insert
         AFTER INSERT ON groups
         BEGIN DELETE FROM listings WHERE id = ${sqlLiteral(member.id)}; END`,
    );

    expect(
      await importCatalog({
        group: { isPackage: true, name: "Tx missing member group" },
        kind: "group",
        members: [{ listing: member.name }],
        version: 1,
      }),
    ).toEqual({ error: t("catalog_transfer.member_missing"), ok: false });
  });

  it("rejects a group import naming a built-site plan member", async () => {
    using _env = withEnv({ CAN_BUILD_SITES: "true" });
    const member = await createPlanListing("Plan Group Member");

    await expectPlanMemberImportRefused({ name: "Plan Member Group" }, member);
  });

  it("rejects a group import when the member gains its plan inside the transaction", async () => {
    // The request-level read sees a plain listing; a write between that read
    // and the transaction flips it into a built-site plan, so only the
    // in-transaction member recheck can roll the whole import back.
    const member = await createTestListing({ name: "Tx flipped member" });
    await execute(
      sql`CREATE TRIGGER plan_member_after_group_insert
         AFTER INSERT ON groups
         BEGIN UPDATE listings SET assign_built_site = 1 WHERE id = ${sqlLiteral(member.id)}; END`,
    );

    try {
      await expectPlanMemberImportRefused(
        { isPackage: true, name: "Tx flipped member group" },
        member,
      );
    } finally {
      await execute(sql`DROP TRIGGER plan_member_after_group_insert`);
    }
  });
});

/** Run a group import naming one member and assert the shared built-site plan
 *  refusal plus that no group was created — nothing partially imports. */
async function expectPlanMemberImportRefused(
  group: { isPackage?: boolean; name: string },
  member: { name: string },
): Promise<void> {
  expect(
    await importCatalog({
      group,
      kind: "group",
      members: [{ listing: member.name }],
      version: 1,
    }),
  ).toEqual({
    error: sitePlanMemberError(member.name),
    ok: false,
  });
  const { groups } = await import("#db/groups.ts");
  expect((await groups.getAll()).find((row) => row.name === group.name)).toBe(
    undefined,
  );
}
