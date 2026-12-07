import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { getAllListings } from "#db/listings/records.ts";
import { checkSeedDraft, type SeedBlueprint } from "#shared/seeds/blueprint.ts";
import { createSeedBlueprint } from "#shared/seeds/create.ts";
import { emptyListingDraft, type SeedDraft } from "#shared/seeds/draft.ts";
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

  it("creates a daily listing's bookings on its date", async () => {
    await createSeedBlueprint(
      blueprintOf({
        listings: [
          {
            ...emptyListingDraft(),
            customers: "2",
            date: "2026-12-20",
            durationDays: "2",
            listingType: "daily",
            maxAttendees: "4",
            name: "Daily listing",
          },
        ],
      }),
    );
    const [listing] = await getAllListings();
    expect(listing!.listingType).toBe("daily");
    const rows = await getAttendeesRaw(listing!.id);
    expect(rows).toHaveLength(2);
    expect(listing!.date).toBe("");
    expect(rows.every((row) => row.date === "2026-12-20")).toBe(true);
  });

  it("creates a listing that lets customers choose the number of days", async () => {
    const created = await createSeedBlueprint(
      blueprintOf({
        listings: [
          {
            ...emptyListingDraft(),
            customisableDays: true,
            durationDays: "3",
            listingType: "daily",
            name: "Flexible listing",
          },
        ],
      }),
    );
    expect(created).toEqual({
      ok: true,
      result: { attendeesCreated: 0, listingsCreated: 1 },
    });
    const [listing] = await getAllListings();
    expect(listing!.customisableDays).toBe(true);
    expect(listing!.dayPrices).toEqual({ 1: 0, 2: 0, 3: 0 });
  });

  it("adds another shop on a second run with new names", async () => {
    const first = exampleSeedDraft();
    await createSeedBlueprint(blueprintOf(first));
    await createSeedBlueprint(blueprintOf(renamed(first, "Two")));
    expect(await getAllListings()).toHaveLength(2);
  });
});
