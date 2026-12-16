import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, it } from "@std/testing/bdd";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import { getDb } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  createServicingHold,
  createTestServicingEvent,
  getServicingEvent,
  renderAdminPage,
  updateServicingEvent,
} from "#test-utils/servicing.ts";
import { adminFormPost } from "#test-utils/session.ts";

describeWithEnv("admin servicing routes", { db: true }, () => {
  beforeAll(setupAdminPageTest);

  it("the servicing list route renders service-event row details", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 5,
      name: "Route Room",
    });
    const event = await createTestServicingEvent({
      bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 2 }],
      name: "Route Service",
    });
    const deletedListing = await createTestListing({
      maxAttendees: 5,
      name: "Deleted Route Listing",
    });
    await createTestServicingEvent({
      bookings: [{ listingId: deletedListing.id, quantity: 1 }],
      name: "Undated Route Service",
    });
    await getDb().execute(
      sql`DELETE FROM listings WHERE id = ${deletedListing.id}`,
    );

    const html = await renderAdminPage("/admin/servicing");

    expectIncludesAll(html, [
      'class="servicing-event"',
      `/admin/servicing/${event.id}`,
      "Route Service",
      "Route Room",
      "<td>2</td>",
      "Undated Route Service",
    ]);
    assert(!html.includes("Deleted Route Listing"));
  });

  it("the servicing update route updates name and booking quantity", async () => {
    const { event, id, listing } = await createServicingHold({
      name: "Before Route Update",
      quantity: 3,
    });

    // The page's quantity input is named `quantity<listing id>`; a field with
    // any other name is dropped by the form parser, so the POST below must
    // use the real name or the route rejects it.
    const { response } = await adminFormPost(`/admin/servicing/${id}`, {
      name: "After Route Update",
      [`quantity${listing.id}`]: "1",
      servicingRevision: servicingStateRevision(event),
    });

    assertStringIncludes(
      response.headers.get("location") ?? "",
      `/admin/servicing/${id}`,
    );
    // Read the row the route itself wrote — the next helper call would
    // overwrite it, and a rejected POST must not pass this assertion.
    const saved = await getServicingEvent(id);
    expect(saved).toMatchObject({
      bookings: [{ listingId: listing.id, quantity: 1 }],
      name: "After Route Update",
    });
    // A booking without an explicit quantity keeps the default of one.
    const updated = await updateServicingEvent(id, {
      bookings: [{ listingId: listing.id }],
      name: "Default Quantity Update",
    });
    expect(updated.bookings[0]!.quantity).toBe(1);
  });

  it("the servicing update route records costs when amount is present", async () => {
    const { id, listing } = await createServicingHold({
      name: "Route Cost",
    });

    const { response } = await adminFormPost(`/admin/servicing/${id}`, {
      amount: "12.34",
      memo: "Route cost",
      targetListingId: String(listing.id),
    });

    assertStringIncludes(
      response.headers.get("location") ?? "",
      `/admin/servicing/${id}`,
    );
  });

  it("servicing create rejects retained zero-quantity and over-capacity holds", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 1,
      name: "Validation Room",
    });

    // A zero-quantity form submission creates an unlinked service event and
    // redirects to its edit page.
    const { response: noQtyResponse } = await adminFormPost(
      "/admin/servicing/new",
      {
        name: "No Quantity Service",
        [`quantity${listing.id}`]: "0",
      },
    );
    expect(noQtyResponse.status).toBe(302);
    expect(noQtyResponse.headers.get("location") ?? "").toMatch(
      /^\/admin\/servicing\/\d+/,
    );
    noQtyResponse.body?.cancel();

    await expect(
      createTestServicingEvent({
        bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 0 }],
        name: "Zero Quantity Service",
      }),
    ).rejects.toThrow("capacity slot");

    const unlinked = await createTestServicingEvent({
      bookings: [],
      date: "2099-07-03",
      name: "Unlinked Service",
    });
    expect(unlinked.bookings).toEqual([]);
    expect(unlinked.date).toBe("2099-07-03");

    const defaultQuantity = await createTestServicingEvent({
      bookings: [{ date: "2099-07-02", listingId: listing.id }],
      name: "Default Quantity Service",
    });
    expect(defaultQuantity.bookings[0]!.quantity).toBe(1);

    await expect(
      createTestServicingEvent({
        bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 2 }],
        name: "Over Capacity Service",
      }),
    ).rejects.toThrow();
  });
});
