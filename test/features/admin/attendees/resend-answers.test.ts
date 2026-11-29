/** Re-sending a booking notification renders the buyer's free-text answers
 * as they stand now, both booking and listing answers. */

import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttendee,
  submitAttendeeEdit,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { seedListingLevelQuestion } from "#test-utils/db-helpers/question-seeds.ts";
import { createFreeTextQuestion } from "#test-utils/db-helpers/questions.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import { stubFetchEachTest } from "#test-utils/fetch-stub.ts";
import { expectOwedResend } from "./resend-press.ts";

describeWithEnv(
  "re-sending with a buyer's free-text answer",
  { db: true },
  () => {
    const fetch = stubFetchEachTest(() => new Response("{}"));

    /** The confirmation texts sent to this buyer, in send order. */
    const buyerEmailTexts = (buyer: string): string[] =>
      fetch.calls.flatMap(({ args }) => {
        const [, options] = args as [string, RequestInit];
        const body = JSON.parse(options.body as string) as {
          to?: string[];
          text?: string;
        };
        return body.to?.[0] === buyer && body.text !== undefined
          ? [body.text]
          : [];
      });

    test("renders the free-text answer as it stands now", async () => {
      await configureTestEmail();
      const listing = await createTestListing({ maxAttendees: 100 });
      const questionId = await createFreeTextQuestion([listing.id]);
      const attendee = await createTestAttendee(
        listing.id,
        listing.slug,
        "Current Wording",
        "wording@example.com",
        1,
        "",
        { [`question${questionId}`]: "Coming by bus" },
      );
      const edited = await submitAttendeeEdit(attendee.id, {
        email: "wording@example.com",
        extra: { [`question${questionId}`]: "Coming by train" },
        name: "Current Wording",
      });
      expect(edited.status).toBe(302);

      await expectOwedResend(attendee.id, "Current Wording");
      const resent = buyerEmailTexts("wording@example.com").at(-1);
      assertStringIncludes(resent ?? "", "Anything else?: Coming by train");
      assert(!(resent ?? "").includes("Coming by bus"));
    });

    test("renders the listing answer once for a booking of two places", async () => {
      await configureTestEmail();
      const listing = await createTestListing({
        maxAttendees: 100,
        maxQuantity: 2,
        name: "Disco A",
      });
      const { question } = await seedListingLevelQuestion(
        [listing.id],
        "Pupil name",
      );
      const attendee = await createTestAttendee(
        listing.id,
        listing.slug,
        "Ticket Buyer",
        "tickets@example.com",
        2,
        "",
        { [`question${question.id}_line${listing.id}_0_0_ticket0`]: "Ava" },
      );

      await expectOwedResend(attendee.id, "Ticket Buyer");
      const text = buyerEmailTexts("tickets@example.com").at(-1) ?? "";
      expect(text.match(/Pupil name \(Disco A\): Ava/g)).toEqual([
        "Pupil name (Disco A): Ava",
      ]);
    });
  },
);
