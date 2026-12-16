import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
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

describeWithEnv("servicing feature enablement", { db: true }, () => {
  it("creating a servicing event enables the feature", async () => {
    const listing = await createTestListing({ maxAttendees: 10, name: "Room" });
    const { response } = await adminFormPost("/admin/servicing/new", {
      [`quantity${listing.id}`]: "1",
      name: "Boiler service",
    });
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
    await enableFeature("servicing");
    await withFeatureWriteFailure(async () => {
      const { response } = await adminFormPost("/admin/servicing/new", {
        [`quantity${listing.id}`]: "1",
        name: "Boiler service",
      });
      expectRedirectWithFlash(
        "/admin/servicing/new",
        expect.stringContaining("feature enable failed"),
        false,
      )(response);
      response.body?.cancel();
    });
    expect(await servicingRowsForListing(listing.id)).toEqual([]);
  });

  it("a feature write failure does not update a servicing event", async () => {
    const { event, id, listing } = await createServicingHold({
      name: "Before",
    });
    await enableFeature("servicing");
    await withFeatureWriteFailure(async () => {
      const { response } = await adminFormPost(`/admin/servicing/${id}`, {
        [`quantity${listing.id}`]: "2",
        name: "After",
        servicingRevision: servicingStateRevision(event),
      });
      expectRedirectWithFlash(
        `/admin/servicing/${id}`,
        expect.stringContaining("feature enable failed"),
        false,
      )(response);
      response.body?.cancel();
    });
    const unchanged = await getServicingEvent(id);
    expect(unchanged?.name).toBe("Before");
    expect(unchanged?.bookings[0]?.quantity).toBe(1);
  });

  it("a feature write failure does not duplicate a servicing event", async () => {
    const { id, listing } = await createServicingHold();
    await enableFeature("servicing");
    await withFeatureWriteFailure(async () => {
      const { response } = await adminFormPost(
        `/admin/servicing/${id}/duplicate`,
        {},
      );
      expectRedirectWithFlash(
        `/admin/servicing/${id}`,
        expect.stringContaining("feature enable failed"),
        false,
      )(response);
      response.body?.cancel();
    });
    expect(await servicingRowsForListing(listing.id)).toHaveLength(1);
  });
});
