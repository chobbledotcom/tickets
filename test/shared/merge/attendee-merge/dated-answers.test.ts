/** A merge keeps each answer on its booking row, not on another row of the
 * same listing. */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { countStoredAnswersByDate } from "#test-utils/db-helpers/line-answers.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { seedListingLevelQuestion } from "#test-utils/db-helpers/question-seeds.ts";
import { mergedLineTexts, saveLineAnswer } from "./helpers.ts";

describeWithEnv("a merge of answers on booking rows", { db: true }, () => {
  test("keeps each answer on its own date", async () => {
    const listing = await createDailyTestListing({ maxAttendees: 10 });
    const target = await bookTestAttendee(
      [{ date: "2026-06-01", listingId: listing.id }],
      "Alice",
    );
    const source = await bookTestAttendee(
      [{ date: "2026-06-08", listingId: listing.id }],
      "Bob",
    );
    const { question } = await seedListingLevelQuestion();
    await saveLineAnswer(target.id, listing.id, question.id, "Ava");
    await saveLineAnswer(source.id, listing.id, question.id, "Ben");

    expect(await mergedLineTexts(source, target)).toEqual(["Ava", "Ben"]);
    expect(await countStoredAnswersByDate(target.id)).toEqual([1, 1]);
  });

  for (const quantity of [0, 1]) {
    test(`keeps a folded answer on its package even with quantity ${quantity}`, async () => {
      const listing = await createDailyTestListing({ maxAttendees: 10 });
      const parent = await createTestListing();
      const path = { parentListingId: parent.id };
      const sameDate = { ...path, date: "2026-06-01", listingId: listing.id };
      const target = await bookTestAttendee([sameDate], "Alice");
      const packaged = { ...sameDate, packageGroupId: 9, quantity };
      const source = await bookTestAttendee([packaged], "Bob");
      const { question } = await seedListingLevelQuestion();
      await saveLineAnswer(target.id, listing.id, question.id, "Ava", path);
      await saveLineAnswer(source.id, listing.id, question.id, "Ben", path);

      expect((await mergedLineTexts(source, target)).toSorted()).toEqual([
        "Ava",
        "Ben",
      ]);
    });
  }
});
