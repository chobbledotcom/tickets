/**
 * Deleting a listing through the admin JSON API, the HTML confirmation page,
 * and the unverified delete endpoint: every path runs through `listingRecord.remove`,
 * removes the listing, unlinks its attendees, and logs the attendee count.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectApiDeleteOk } from "#test/blackbox/api.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { followTo, openBareApiShop } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

describeWithEnv("blackbox > listings > delete", { db: true }, () => {
  it("deletes a listing with attendees through the API and the page and logs both", async () => {
    const { api, app } = await openBareApiShop();

    const apiListing = await addListing(api, {
      max_attendees: 10,
      name: "API Workshop",
    });
    await addBooking(api, apiListing, {
      email: "ada@example.com",
      name: "Ada",
    });
    await addBooking(api, apiListing, {
      email: "grace@example.com",
      name: "Grace",
    });

    await expectApiDeleteOk(
      api,
      `/api/admin/listings/${apiListing.id}`,
      "API Workshop",
    );
    expect((await api.get(`/api/admin/listings/${apiListing.id}`)).status).toBe(
      404,
    );

    const pageListing = await addListing(api, {
      max_attendees: 10,
      name: "Page Workshop",
    });
    await addBooking(api, pageListing, {
      email: "linus@example.com",
      name: "Linus",
    });
    const deletePath = `/admin/listing/${pageListing.id}/delete`;

    const wrong = await app.submit(deletePath, { confirmIdentifier: "Wrong" });
    await followTo(
      app,
      wrong,
      deletePath,
      "Listing name does not match",
      "error",
    );
    expect(
      (await api.get(`/api/admin/listings/${pageListing.id}`)).status,
    ).toBe(200);

    const deleted = await app.submit(deletePath, {
      confirmIdentifier: "Page Workshop",
    });
    await followTo(app, deleted, "/admin", "Listing deleted");
    expect(
      (await api.get(`/api/admin/listings/${pageListing.id}`)).status,
    ).toBe(404);

    const logText = pageText(
      pageRegion(await app.get("/admin/log"), "main", "activity log"),
    );
    expect(logText).toContain(
      "Listing 'API Workshop' deleted (2 attendee(s) removed)",
    );
    expect(logText).toContain(
      "Listing 'Page Workshop' deleted (1 attendee(s) removed)",
    );
  });

  it("removes a listing via verify_identifier=false, logs it, and answers 404 when missing", async () => {
    const { api, app, csrfToken } = await openBareApiShop();
    const listing = await addListing(api, {
      max_attendees: 10,
      name: "Direct Workshop",
    });
    await addBooking(api, listing, {
      email: "maya@example.com",
      name: "Maya",
    });

    const directPath = `/admin/listing/${listing.id}/delete?verify_identifier=false`;
    const deleted = await app.postRaw(directPath, { csrfToken });
    await followTo(app, deleted, "/admin", "Listing deleted");
    expect((await api.get(`/api/admin/listings/${listing.id}`)).status).toBe(
      404,
    );

    const logText = pageText(
      pageRegion(await app.get("/admin/log"), "main", "activity log"),
    );
    expect(logText).toContain(
      "Listing 'Direct Workshop' deleted (1 attendee(s) removed)",
    );

    const missing = await app.postRaw(directPath, { csrfToken });
    expect(missing.status).toBe(404);
  });
});
