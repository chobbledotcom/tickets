import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createServicingHold,
  getServicingEvent,
  servicingRowsForListing,
} from "#test-utils/servicing.ts";
import { adminFormPost } from "#test-utils/session.ts";
import {
  enableFeature,
  storedFeatureEnabled,
  withFeatureWriteFailure,
} from "#test-utils/settings.ts";

const expectFeatureFailure = async (post: () => Promise<unknown>) => {
  await enableFeature("servicing");
  await expect(withFeatureWriteFailure(post)).rejects.toThrow(
    "feature enable failed",
  );
};

describeWithEnv("servicing feature enablement", { db: true }, () => {
  it("refuses creating a servicing event while the feature is off, and creates once enabled", async () => {
    const listing = await createTestListing({ maxAttendees: 10, name: "Room" });
    const payload = {
      [`quantity${listing.id}`]: "1",
      name: "Boiler service",
    };

    const blocked = await adminFormPost("/admin/servicing/new", payload);
    expect(blocked.response.status).toBe(404);
    blocked.response.body?.cancel();
    expect(await servicingRowsForListing(listing.id)).toEqual([]);

    await enableFeature("servicing");
    const { response } = await adminFormPost("/admin/servicing/new", payload);
    expect(response.status).toBe(302);
    response.body?.cancel();
    expect(await storedFeatureEnabled("servicing")).toBe(true);
    const rows = await servicingRowsForListing(listing.id);
    expect(rows).toHaveLength(1);
    const savedRow = rows[0];
    if (!savedRow) throw new Error("Servicing event was not stored");
    expect(await getServicingEvent(savedRow.id)).toMatchObject({
      bookings: [{ listingId: listing.id, quantity: 1 }],
      name: "Boiler service",
    });
  });

  it("a feature write failure does not create a servicing event", async () => {
    const listing = await createTestListing({ maxAttendees: 10, name: "Room" });
    await expectFeatureFailure(() =>
      adminFormPost("/admin/servicing/new", {
        [`quantity${listing.id}`]: "1",
        name: "Boiler service",
      }),
    );
    expect(await servicingRowsForListing(listing.id)).toEqual([]);
  });

  it("a feature write failure does not update a servicing event", async () => {
    const { event, id, listing } = await createServicingHold({
      name: "Before",
    });
    await expectFeatureFailure(() =>
      adminFormPost(`/admin/servicing/${id}`, {
        [`quantity${listing.id}`]: "2",
        name: "After",
        servicingRevision: servicingStateRevision(event),
      }),
    );
    const unchanged = await getServicingEvent(id);
    expect(unchanged?.name).toBe("Before");
    expect(unchanged?.bookings[0]?.quantity).toBe(1);
  });

  it("a feature write failure does not duplicate a servicing event", async () => {
    const { id, listing } = await createServicingHold();
    await expectFeatureFailure(() =>
      adminFormPost(`/admin/servicing/${id}/duplicate`),
    );
    expect(await servicingRowsForListing(listing.id)).toHaveLength(1);
  });
});
