import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { apiRequest } from "#test-utils/session.ts";

describeWithEnv(
  "Admin API - Listings - activity links",
  {
    db: true,
  },
  () => {
    it("an update links its activity log row to the listing it changed", async () => {
      const listing = await createTestListing({ name: "Linked Camp" });
      await apiRequest(`/api/admin/listings/${listing.id}`, {
        body: { name: "Linked Camp Two" },
        method: "PUT",
      });

      const entry = (await getAllActivityLog()).find(
        (log) => log.message === "Listing 'Linked Camp Two' updated",
      );
      expect(entry?.listingId).toBe(listing.id);
      expect(entry?.attendeeId).toBeNull();
    });
  },
);
