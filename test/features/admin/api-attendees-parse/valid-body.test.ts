import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { assertJson } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createBooking } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { apiRequest } from "#test-utils/session.ts";

describeWithEnv("Admin API - create body parsing", { db: true }, () => {
  it("resolves named status, unknown status refusal, daily duration, created instant, and duplicate slots", async () => {
    const standard = await createTestListing({
      fields: "email",
      maxAttendees: 10,
      maxQuantity: 3,
      name: "Standard Fair",
      unitPrice: 500,
    });
    const daily = await createTestListing({
      listingType: "daily",
      maxAttendees: 10,
      name: "Daily Fair",
    });
    const statusRes = await assertJson(
      apiRequest("/api/admin/attendee-statuses", {
        body: { name: "VIP" },
        method: "POST",
      }),
      201,
    );
    const vipId = statusRes.status.id as number;

    const vipCreated = await assertJson(
      createBooking(standard.id, {
        created: "2026-09-01T11:00:00+02:00",
        lines: [{ listingId: standard.id, price: 400, quantity: 2 }],
        name: "  VIP Buyer  ",
        notifications: false,
        status: "VIP",
        ticketToken: "parse-token-1",
      }),
      201,
    );
    expect(vipCreated.attendee).toMatchObject({
      created: "2026-09-01T09:00:00.000Z",
      email_pending: 0,
      name: "VIP Buyer",
      remaining_balance: 800,
      status_id: vipId,
      ticket_token: "parse-token-1",
    });

    // Omitting notifications defaults to true, flagging the buyer email as owed.
    await assertJson(
      createBooking(standard.id, {
        email: "owed@example.com",
        name: "Default Notify",
      }),
      201,
      (body) => expect(body.attendee.email_pending).toBe(2),
    );

    await assertJson(
      createBooking(standard.id, { status: "No such status" }),
      400,
      (body) => expect(body.error).toBe("Unknown status 'No such status'"),
    );

    await assertJson(
      createBooking(daily.id, {
        lines: [
          {
            date: "2026-08-14",
            durationDays: 2,
            listingId: daily.id,
            quantity: 1,
          },
        ],
      }),
      201,
      (body) =>
        expect(body.attendee).toMatchObject({
          date: "2026-08-14",
          end_date: "2026-08-16",
        }),
    );

    await assertJson(
      createBooking(daily.id, {
        lines: [{ date: "2026-08-20", listingId: daily.id, quantity: 1 }],
        name: "One Day",
      }),
      201,
      (body) =>
        expect(body.attendee).toMatchObject({
          date: "2026-08-20",
          end_date: "2026-08-21",
        }),
    );

    await assertJson(
      createBooking(standard.id, {
        lines: [
          { listingId: standard.id, quantity: 1 },
          { listingId: standard.id, quantity: 1 },
        ],
      }),
      400,
      (body) => expect(body.error).toBe("Two lines book the same slot"),
    );
  });
});
