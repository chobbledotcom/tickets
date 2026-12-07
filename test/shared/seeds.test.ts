import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { getAllListings } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { checkSeedDraft, type SeedBlueprint } from "#shared/seeds/blueprint.ts";
import { createSeedBlueprint } from "#shared/seeds/create.ts";
import type { SeedDraft } from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";

const blueprintOf = (draft: SeedDraft): SeedBlueprint => {
  const result = checkSeedDraft(draft);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.blueprint;
};

const renamed = (draft: SeedDraft, suffix: string): SeedDraft => ({
  listings: draft.listings.map((listing) => ({
    ...listing,
    name: `${listing.name} ${suffix}`,
  })),
});

describeWithEnv("seeds", { db: true }, () => {
  it("reports exactly what it created and stores free records", async () => {
    const created = await createSeedBlueprint(blueprintOf(exampleSeedDraft()));
    expect(created).toEqual({
      ok: true,
      result: { attendeesCreated: 5, listingsCreated: 1 },
    });
    const [listing] = await getAllListings();
    expect(listing!.active).toBe(true);
    expect(listing!.unitPrice).toBe(0);
    expect(listing!.listingType).toBe("standard");
    expect(listing!.maxAttendees).toBe(20);
    const rows = await getAttendeesRaw(listing!.id);
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => Number(row.price_paid) === 0)).toBe(true);
    expect(rows.reduce((total, row) => total + row.quantity, 0)).toBe(20);
    const decrypted = await decryptAttendees(rows, await getTestPrivateKey());
    expect(decrypted.every((row) => row.payment_id === "")).toBe(true);
  });

  it("adds another shop on a second run with new names", async () => {
    const first = exampleSeedDraft();
    await createSeedBlueprint(blueprintOf(first));
    await createSeedBlueprint(blueprintOf(renamed(first, "Two")));
    expect(await getAllListings()).toHaveLength(2);
  });

  it("throws when the public key is not configured", async () => {
    settings.setForTest({ public_key: "" });
    await expect(
      createSeedBlueprint(blueprintOf(exampleSeedDraft())),
    ).rejects.toThrow("Public key not configured");
    settings.clearTestOverrides();
  });
});
