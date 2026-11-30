import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import {
  getAttendeeAnswersBatch,
  getAttendeeTextAnswers,
} from "#db/questions/attendee-answers/reads.ts";
import { sql } from "#db/sql.ts";
import { assembleCheckoutMetadata } from "#shared/payment-helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { seedQuestion } from "#test-utils/db-helpers/question-seeds.ts";
import { signedMeta, singleItem } from "#test-utils/factories.ts";
import { setupStripe } from "#test-utils/settings.ts";
import {
  checkoutSessionEvent,
  expectWebhookProcessed,
} from "#test-utils/webhooks.ts";

describeWithEnv(
  "server webhooks > custom questions (single-ticket)",
  { db: true },
  () => {
    // Fetches a listing's attendees and returns the sole one's id, confirming
    // exactly one booking was made before a test reads its saved answers.
    const soleAttendeeId = async (listingId: number): Promise<number> => {
      const { getAttendeesRaw } = await import(
        "#test-utils/db-helpers/attendees.ts"
      );
      const attendees = await getAttendeesRaw(listingId);
      expect(attendees.length).toBe(1);
      return attendees[0]!.id;
    };

    test("saves custom question answers for paid single-ticket checkout", async () => {
      await setupStripe();

      const listing = await createTestListing({
        maxAttendees: 50,
        name: "Single Q Paid",
        unitPrice: 1000,
      });

      const {
        answers: [a1],
      } = await seedQuestion({
        answers: ["Vegan"],
        listingIds: [listing.id],
        text: "Dietary needs?",
      });

      await expectWebhookProcessed(
        checkoutSessionEvent({
          amountTotal: 1000,
          eventId: "evt_single_q",
          metadata: signedMeta(
            {
              answer_ids: JSON.stringify({
                [String(listing.id)]: [a1.id],
              }),
              email: "qsingle@example.com",
              items: singleItem(listing.id, 1, 1000),
              name: "Q Single Buyer",
            },
            1000,
          ),
          paymentIntent: "pi_single_q",
          sessionId: "cs_single_q",
        }),
      );

      const attendeeId = await soleAttendeeId(listing.id);

      // Verify custom question answers were saved
      const batch = await getAttendeeAnswersBatch([attendeeId], {
        texts: false,
      });
      expect(batch.get(attendeeId)).toEqual([a1.id]);
    });

    test("keeps submitted text sealed until the paid webhook books it", async () => {
      await setupStripe();

      const listing = await createTestListing({
        maxAttendees: 50,
        name: "Round Trip Paid",
        unitPrice: 1000,
      });
      const { question } = await seedQuestion({
        displayType: "free_text",
        listingIds: [listing.id],
        text: "Access needs?",
      });

      // Capture the real form submission, then use the production sealer.
      const { stubCheckout } = await import("#test-utils/checkout.ts");
      const { checkout, getCaptured } = stubCheckout("cs_round_trip");
      const { expectCheckoutRedirect } = await import(
        "#test-utils/assertions.ts"
      );
      const { submitTicketForm } = await import("#test-utils/csrf.ts");
      try {
        expectCheckoutRedirect(
          await submitTicketForm(listing.slug, {
            email: "rt@example.com",
            name: "Round Tripper",
            [`question${question.id}`]: "Step-free entrance",
          }),
        );
      } finally {
        checkout.restore();
      }

      expect(getCaptured()!.textAnswers).toEqual({
        booking: [{ questionId: question.id, text: "Step-free entrance" }],
      });
      expect((await getDb().execute(sql`SELECT id FROM strings`)).rows).toEqual(
        [],
      );
      const metadata = await assembleCheckoutMetadata(
        "stripe",
        getCaptured()!,
        1000,
      );
      expect(JSON.stringify(metadata)).not.toContain("Step-free entrance");
      await expectWebhookProcessed(
        checkoutSessionEvent({
          amountTotal: 1000,
          eventId: "evt_round_trip",
          metadata,
          paymentIntent: "pi_round_trip",
          sessionId: "cs_round_trip",
        }),
      );

      const textAnswers = await getAttendeeTextAnswers(
        await soleAttendeeId(listing.id),
        await getTestPrivateKey(),
      );
      expect(textAnswers.get(question.id)).toBe("Step-free entrance");
    });
  },
);
