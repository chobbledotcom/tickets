import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { hmacHashSync } from "#crypto/hashing.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { seedOrderActivity } from "#test-utils/contact-tokens.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { cloneTestBookings } from "#test-utils/db-helpers/attendee-seeding.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  latestAttendee,
  submitBuyerOrder,
} from "#test-utils/reservation/helpers.ts";
import { adminGet } from "#test-utils/session.ts";

describeWithEnv("server previous bookings", { db: true }, () => {
  it("counts all 137 past orders across both contacts but shows only the latest 100", async () => {
    const email = "many-previous@example.com";
    const phone = "+447700900137";
    const paid = await createTestListing({
      maxAttendees: 5,
      name: "Old paid order",
      thankYouUrl: "https://example.com",
      unitPrice: 1250,
    });
    expect((await submitBuyerOrder(paid, { email })).status).toBe(302);

    const free = await createTestListing({ maxAttendees: 200 });
    const { attendee: firstPhoneOrder } = await createTestAttendeeDirect(
      free.id,
      "Phone orders",
      "",
      1,
      phone,
    );
    const tokens = Array.from({ length: 134 }, (_, i) => `past-order-${i}`);
    const cloneIds = await cloneTestBookings(
      firstPhoneOrder.id,
      tokens.map(hmacHashSync),
    );
    // Deleted orders still have contact tokens. They must not hide older live orders.
    const removed = Array.from({ length: 265 }, (_, i) => `removed-order-${i}`);
    await seedOrderActivity("", phone, "admin", [...tokens, ...removed]);
    const { attendee: both } = await createTestAttendeeDirect(
      free.id,
      "Both contacts",
      email,
      1,
      phone,
    );
    const { attendee: viewer } = await createTestAttendeeDirect(
      free.id,
      "Open order",
      email,
      1,
      phone,
    );
    const html = await (await adminGet(`/admin/attendees/${viewer.id}`)).text();
    expectIncludesAll(html, [
      '<div class="stat-value">137</div>',
      '<div class="stat-value">£12.50</div>',
      "Showing the latest 100 of 137 orders.",
    ]);
    const linkedOrders = Array.from(
      html.matchAll(/href="\/admin\/attendees\/(\d+)">#\d+<\/a>/g),
      ([, id]) => Number(id),
    );
    expect(linkedOrders).toEqual([
      both.id,
      ...cloneIds.toReversed().slice(0, 99),
    ]);
  });

  it("the total value does not add owed balance to the gross booking value", async () => {
    const listing = await createTestListing({
      maxAttendees: 5,
      name: "Owed Previous",
      thankYouUrl: "https://example.com",
      unitPrice: 1000,
    });
    const response = await submitBuyerOrder(listing, {
      email: "owed-previous@example.com",
    });
    expect(response.status).toBe(302);
    const previous = await latestAttendee();
    expect(previous.pricePaid).toBe(1000);
    expect(previous.remainingBalance).toBe(1000);

    const { attendee: viewer } = await createTestAttendeeDirect(
      listing.id,
      "Viewer",
      "owed-previous@example.com",
    );

    const html = await (await adminGet(`/admin/attendees/${viewer.id}`)).text();
    expectIncludesAll(html, [
      `href="/admin/attendees/${previous.id}"`,
      '<td class="col-amount">£10</td>',
    ]);
    assert(!html.includes('<td class="col-amount">£20</td>'));
  });
});
