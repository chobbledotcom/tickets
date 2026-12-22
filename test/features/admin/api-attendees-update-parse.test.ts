import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createQuestion } from "#test/shared/db/questions/helpers.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createBooking } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { apiRequest } from "#test-utils/session.ts";

const putAttendee = (attendeeId: number, body: Record<string, unknown>) =>
  apiRequest(`/api/admin/attendees/${attendeeId}`, { body, method: "PUT" });

describeWithEnv("Admin API - update body parsing", { db: true }, () => {
  it("refuses fixed fields, invalid contact, status, receipts, taxable adjustments, lines, and flags", async () => {
    const listing = await createTestListing({
      maxAttendees: 10,
      maxQuantity: 3,
      name: "Update Fair",
      unitPrice: 500,
    });
    const other = await createTestListing({
      maxAttendees: 10,
      maxQuantity: 3,
      name: "Other Fair",
      unitPrice: 300,
    });
    const vipStatus = await assertJson(
      apiRequest("/api/admin/attendee-statuses", {
        body: { name: "VIP" },
        method: "POST",
      }),
      201,
    );
    const vipId = vipStatus.status.id as number;
    const created = await assertJson(createBooking(listing.id), 201);
    const id = created.attendee.id as number;
    const defaultStatusId = created.attendee.status_id as number;

    const refusals: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ created: "2026-09-01T09:00:00Z" }, "created cannot be changed"],
      [{ external_id: "EXT-1" }, "external_id cannot be changed"],
      [{ external_source_id: 1 }, "external_source_id cannot be changed"],
      [{ notifications: false }, "notifications cannot be changed"],
      [
        { external_id: "EXT-1", external_source_id: 1, status: "VIP" },
        "external_id cannot be changed",
      ],
      [{ ticketToken: "new-token" }, "ticketToken cannot be changed"],
      [{ email: "not-an-email" }, "Please enter a valid email address"],
      [{ status: "" }, "status must be text"],
      [{ status: 5 }, "status must be text"],
      [{ status: "No such status" }, "Unknown status 'No such status'"],
      [
        { payments: [{ amount: 0 }] },
        "payments[0].amount must be a positive whole number of pence or cents",
      ],
      [
        {
          adjustments: [{ amount: 100, description: "Taxed", taxable: true }],
        },
        "adjustments[0].taxable only applies when a booking is created",
      ],
      [
        {
          adjustments: [
            { amount: 50, description: "Plain" },
            { amount: 100, description: "Taxed", taxable: true },
          ],
        },
        "adjustments[1].taxable only applies when a booking is created",
      ],
      [{ lines: "bad" }, "lines must be an array"],
      [{ lines: [] }, "Add at least one booking line"],
      [
        { lines: [{ listingId: 99999, quantity: 1 }] },
        "lines[0] references an unknown listing",
      ],
      [
        { deleteRemovedAnswers: "yes" },
        "deleteRemovedAnswers must be true or false",
      ],
      [{ answers: 5 }, "answers must be an array"],
    ];
    for (const [body, error] of refusals) {
      await assertJson(putAttendee(id, body), 400, (parsed) =>
        expect(parsed.error).toBe(error),
      );
    }

    // Omitted status keeps the stored status; named status switches to it.
    await assertJson(putAttendee(id, { name: "Ada King" }), 200, (parsed) => {
      expect(parsed.attendee.name).toBe("Ada King");
      expect(parsed.attendee.status_id).toBe(defaultStatusId);
    });
    await assertJson(
      putAttendee(id, {
        lines: [{ listingId: other.id, quantity: 2 }],
        status: "VIP",
      }),
      200,
      (parsed) => {
        expect(parsed.attendee.status_id).toBe(vipId);
        expect(parsed.attendee.listing_id).toBe(other.id);
        expect(parsed.attendee.quantity).toBe(2);
      },
    );

    // Omitting deleteRemovedAnswers defaults to false and refuses dropping an answered line.
    const lineQuestion = await createQuestion("Note", {
      answerLevel: "listing",
      assignAll: true,
      displayType: "free_text",
    });
    const answered = await assertJson(
      createBooking(listing.id, {
        answers: [
          {
            freeText: "Keep me",
            line: { listing_id: listing.id },
            questionId: lineQuestion.id,
          },
        ],
        name: "Answered Buyer",
      }),
      201,
    );
    await assertJson(
      putAttendee(answered.attendee.id as number, {
        lines: [{ listingId: other.id, quantity: 1 }],
      }),
      400,
      (parsed) =>
        expect(parsed.error).toBe(
          "A line that the update removes holds answers. Send deleteRemovedAnswers: true to remove it and delete its answers.",
        ),
    );
  });
});
