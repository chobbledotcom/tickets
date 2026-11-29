/** A checkout that the released build made can be paid after this build goes
 * live. That build signed `text_answer_ids` into the price proof and staged
 * the typed text in checkout_pending_answers. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { getAttendeesRaw } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { freeTextQuestionsOn } from "#test-utils/db-helpers/question-seeds.ts";
import { signedMeta, singleItem } from "#test-utils/factories.ts";
import { seedReleasedCheckoutText } from "#test-utils/kek.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import { setupStripe } from "#test-utils/settings.ts";
import {
  checkoutSessionEvent,
  expectWebhookProcessed,
} from "#test-utils/webhooks.ts";

const expectNoStagedText = (): Promise<void> =>
  expectQueryRows(sql`SELECT session_index FROM checkout_pending_answers`, []);

describeWithEnv(
  "server webhooks > a checkout from the released build",
  { db: true },
  () => {
    test("books a paid session in the released shape with its staged text, and takes the staged row back", async () => {
      await setupStripe();
      const listing = await createTestListing({
        maxAttendees: 5,
        name: "Released Build",
        unitPrice: 1000,
      });
      const [question] = await freeTextQuestionsOn(listing.id, [
        "Access needs?",
      ]);
      await seedReleasedCheckoutText(
        "cs_released",
        { [String(question.id)]: "Step-free entrance" },
        new Date().toISOString(),
      );
      const event = checkoutSessionEvent({
        amountTotal: 1000,
        eventId: "evt_released",
        metadata: signedMeta(
          {
            email: "released@example.com",
            items: singleItem(listing.id, 1, 1000),
            name: "Released Buyer",
            text_answer_ids: JSON.stringify({
              [String(listing.id)]: [{ q: question.id, s: 1 }],
            }),
          },
          1000,
        ),
        paymentIntent: "pi_released",
        sessionId: "cs_released",
      });

      await expectWebhookProcessed(event);
      await expectWebhookProcessed(event);

      const attendees = await getAttendeesRaw(listing.id);
      expect(attendees.map(({ quantity }) => quantity)).toEqual([1]);
      await expectQueryRows(
        sql`SELECT question_id, string_id IS NOT NULL AS has_text FROM attendee_answers WHERE attendee_id = ${attendees[0]!.id}`,
        [{ has_text: 1, question_id: question.id }],
      );
      await expectNoStagedText();
    });
  },
);
