import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { getAllListings } from "#db/listings/records.ts";
import { createSeedBlueprint } from "#shared/seeds/create.ts";
import {
  emptyGroupDraft,
  emptyListingDraft,
  type SeedDraft,
} from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { listingGroupIdsOf } from "#test-utils/db-helpers/groups.ts";
import { blueprintOf, reviewAt } from "#test-utils/seeds.ts";

const TODAY = "2026-12-07";

const renamed = (draft: SeedDraft, suffix: string): SeedDraft => ({
  ...draft,
  groups: draft.groups.map((group) => ({
    ...group,
    name: `${group.name} ${suffix}`,
  })),
  listings: draft.listings.map((listing) => ({
    ...listing,
    name: `${listing.name} ${suffix}`,
  })),
});

describeWithEnv("seeds", { db: true }, () => {
  it("reports exactly what it created and stores free records", async () => {
    const created = await createSeedBlueprint(
      blueprintOf(exampleSeedDraft(TODAY)),
    );
    expect(created).toEqual({
      ok: true,
      result: {
        attendeesCreated: 5,
        groupsCreated: 1,
        listingsCreated: 1,
        reviewsCreated: 1,
      },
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
        groups: [],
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
        reviews: [],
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
        groups: [],
        listings: [
          {
            ...emptyListingDraft(),
            customisableDays: true,
            durationDays: "3",
            listingType: "daily",
            name: "Flexible listing",
          },
        ],
        reviews: [],
      }),
    );
    expect(created).toEqual({
      ok: true,
      result: {
        attendeesCreated: 0,
        groupsCreated: 0,
        listingsCreated: 1,
        reviewsCreated: 0,
      },
    });
    const [listing] = await getAllListings();
    expect(listing!.customisableDays).toBe(true);
    expect(listing!.dayPrices).toEqual({ 1: 0, 2: 0, 3: 0 });
  });

  it("puts each listing in its groups, and a package holds its listings", async () => {
    const created = await createSeedBlueprint(
      blueprintOf({
        groups: [
          { ...emptyGroupDraft(), members: [0], name: "First group" },
          {
            ...emptyGroupDraft(),
            isPackage: true,
            members: [0, 1],
            name: "Weekend package",
          },
        ],
        listings: [
          { ...emptyListingDraft(), name: "First member" },
          { ...emptyListingDraft(), name: "Second member" },
          { ...emptyListingDraft(), name: "No group" },
        ],
        reviews: [],
      }),
    );
    expect(created).toEqual({
      ok: true,
      result: {
        attendeesCreated: 0,
        groupsCreated: 2,
        listingsCreated: 3,
        reviewsCreated: 0,
      },
    });
    const listings = await getAllListings();
    const idsOf = (name: string) =>
      listingGroupIdsOf(listings.find((listing) => listing.name === name)!.id);
    const [first, second, none] = await Promise.all(
      ["First member", "Second member", "No group"].map(idsOf),
    );
    expect(first).toHaveLength(2);
    expect(second).toEqual([first![1]!]);
    expect(none).toEqual([]);
  });

  it("stops at a refused group and creates no listing", async () => {
    const draft = exampleSeedDraft(TODAY);
    await createSeedBlueprint(blueprintOf(draft));
    const again = await createSeedBlueprint(
      blueprintOf({
        ...draft,
        listings: [{ ...draft.listings[0]!, name: "New listing" }],
      }),
    );
    expect(again).toEqual({
      error: "Name is already in use by another listing or group",
      ok: false,
      result: {
        attendeesCreated: 0,
        groupsCreated: 0,
        listingsCreated: 0,
        reviewsCreated: 0,
      },
    });
    expect(await getAllListings()).toHaveLength(1);
  });

  it("stops at a refused review and says what it made before it", async () => {
    const withUrl = (draft: SeedDraft): SeedDraft =>
      reviewAt(draft, 0, { url: "https://example.com/review" });
    const first = exampleSeedDraft(TODAY);
    await createSeedBlueprint(blueprintOf(withUrl(first)));
    const again = await createSeedBlueprint(
      blueprintOf(withUrl(renamed(first, "Two"))),
    );
    expect(again).toEqual({
      error: "That review URL is already used by another review.",
      ok: false,
      result: {
        attendeesCreated: 0,
        groupsCreated: 1,
        listingsCreated: 1,
        reviewsCreated: 0,
      },
    });
  });

  it("adds another shop on a second run with new names", async () => {
    const first = exampleSeedDraft(TODAY);
    await createSeedBlueprint(blueprintOf(first));
    await createSeedBlueprint(blueprintOf(renamed(first, "Two")));
    expect(await getAllListings()).toHaveLength(2);
  });
});
