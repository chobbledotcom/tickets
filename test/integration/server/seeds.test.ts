import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getAllListings } from "#db/listings/records.ts";
import type { SeedDraft } from "#shared/seeds/draft.ts";
import { exampleSeedDraft } from "#shared/seeds/example.ts";
import { assertAdminHtml } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { createExampleData, postSeedDraft } from "#test-utils/seeds.ts";

const TODAY = "2026-12-07";

const renamed = (draft: SeedDraft): SeedDraft => ({
  ...draft,
  groups: draft.groups.map((group) => ({
    ...group,
    name: `${group.name} Two`,
  })),
  listings: draft.listings.map((listing) => ({
    ...listing,
    name: `${listing.name} Two`,
  })),
});

describeWithEnv("server (admin seeds)", { db: true }, () => {
  describe("GET /admin/seeds", () => {
    it("renders the example-data page for an owner", async () => {
      await assertAdminHtml(
        "/admin/seeds",
        "Example data",
        'name="listings.0.name"',
        "Preview example data",
      );
    });

    it("offers the way back to the dashboard", async () => {
      await assertAdminHtml("/admin/seeds", 'href="/admin"');
    });
  });

  describe("POST /admin/seeds", () => {
    it("previews without writing", async () => {
      const response = await postSeedDraft(exampleSeedDraft(TODAY), "preview");
      expect(response.status).toBe(200);
      expect(await getAllListings()).toHaveLength(0);
    });

    it("creates free listings and customers", async () => {
      await createExampleData(TODAY);

      const listings = await getAllListings();
      expect(listings).toHaveLength(1);
      expect(listings[0]!.active).toBe(true);
      expect(listings[0]!.unitPrice).toBe(0);
      const attendees = await getAttendeesRaw(listings[0]!.id);
      expect(attendees).toHaveLength(5);
      expect(attendees.every((row) => Number(row.price_paid) === 0)).toBe(true);
    });

    it("can seed again with new names", async () => {
      const draft = exampleSeedDraft(TODAY);
      await postSeedDraft(draft);
      await postSeedDraft(renamed(draft));
      expect(await getAllListings()).toHaveLength(2);
    });
  });
});
