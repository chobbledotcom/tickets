import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { queryAll } from "#db/client.ts";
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

    /** Send a paid order of one £10 ticket on the listing through the webhook.
     * The metadata carries the buyer and these answer fields. `key` names the
     * event, the payment and the session. */
    const processPaidOrder = (
      listingId: number,
      key: string,
      {
        email,
        name,
        ...answers
      }: Record<string, string> & {
        email: string;
        name: string;
      },
    ) =>
      expectWebhookProcessed(
        checkoutSessionEvent({
          amountTotal: 1000,
          eventId: `evt_${key}`,
          metadata: signedMeta(
            { email, items: singleItem(listingId, 1, 1000), name, ...answers },
            1000,
          ),
          paymentIntent: `pi_${key}`,
          sessionId: `cs_${key}`,
        }),
      );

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

      await processPaidOrder(listing.id, "single_q", {
        answer_ids: JSON.stringify({
          [String(listing.id)]: [a1.id],
        }),
        email: "qsingle@example.com",
        name: "Q Single Buyer",
      });

      const attendeeId = await soleAttendeeId(listing.id);

      // Verify custom question answers were saved
      const batch = await getAttendeeAnswersBatch([attendeeId], {
        texts: false,
      });
      expect(batch.get(attendeeId)).toEqual([a1.id]);
    });

    test("settles booking-only text metadata without a lines property", async () => {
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

      const intent = getCaptured()!;
      expect(intent.textAnswers).toEqual({
        booking: [{ questionId: question.id, text: "Step-free entrance" }],
      });
      expect(await queryAll(sql`SELECT id FROM strings`)).toEqual([]);

      await expectWebhookProcessed(
        checkoutSessionEvent({
          amountTotal: 1000,
          eventId: "evt_round_trip",
          metadata: await assembleCheckoutMetadata("stripe", intent, 1000),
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
