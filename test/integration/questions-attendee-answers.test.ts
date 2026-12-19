import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { execute, queryAll } from "#db/client.ts";
import { runDatabasePruning } from "#db/prune.ts";
import {
  getAttendeeAnswersBatch,
  getAttendeeTextAnswers,
  listingChoiceAnswersPart,
} from "#db/questions/attendee-answers/reads.ts";
import { sql } from "#db/sql.ts";
import {
  addAnswer,
  createAttendee,
  createQuestion,
  saveTextAnswers,
} from "#test/shared/db/questions/helpers.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  createQuestionWithAnswerPair,
  seedListingLevelQuestion,
  seedQuestion,
} from "#test-utils/db-helpers/question-seeds.ts";
import { stringUsedCounts } from "#test-utils/db-helpers/questions.ts";
import { withPoisonedWrite } from "#test-utils/db-poison.ts";
import { testLineAnswer } from "#test-utils/factories-questions.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { expectRejects } from "#test-utils/servicing.ts";

/** The choice answer ids one attendee has saved (undefined when none). Shared by
 *  the replace and rollback tests so the read+assert pair stays one line each. */
const choiceAnswersFor = async (att: {
  id: number;
}): Promise<number[] | undefined> => {
  const batch = await getAttendeeAnswersBatch([att.id], { texts: false });
  return batch.get(att.id);
};

/** "Colour?" question with Red/Blue options, an attendee who has saved Red, and
 *  the checked Red id — the prior state the replace and rollback tests start
 *  from. */
const seedAttendeeHoldingRed = async (): Promise<{
  a1: { id: number };
  a2: { id: number };
  att: { id: number };
}> => {
  const q = await createQuestion("Colour?");
  const a1 = await addAnswer(q.id, 0, "Red");
  const a2 = await addAnswer(q.id, 1, "Blue");
  const listing = await createTestListing();
  const att = await createAttendee(listing.id);
  await saveAttendeeAnswers(new Map([[att.id, [a1.id]]]));
  expect(await choiceAnswersFor(att)).toEqual([a1.id]);
  return { a1, a2, att };
};

/** One attendee's stored text answers, decrypted for the edit form. */
const textAnswersOf = async (attendeeId: number) =>
  await getAttendeeTextAnswers(attendeeId, await getTestPrivateKey());

describeWithEnv("custom questions", { db: true }, () => {
  describe("createAttendee helper", () => {
    it("throws when the listing has no capacity", async () => {
      const listing = await createTestListing({ maxAttendees: 0 });
      await expect(createAttendee(listing.id)).rejects.toThrow(
        "Failed to create attendee",
      );
    });
  });

  describe("attendee answers", () => {
    /** A free-text question plus a fresh attendee to answer it — shared setup
     *  for the text-answer save/dedup tests below. */
    const seedFreeTextQuestion = async (text = "Accessibility needs?") => {
      const q = await createQuestion(text, { displayType: "free_text" });
      const listing = await createTestListing();
      const attendee = await createAttendee(listing.id);
      return { attendee, q };
    };

    it("saves and retrieves attendee answers", async () => {
      const q = await createQuestion("Size?");
      const a1 = await addAnswer(q.id, 0, "Small");
      await addAnswer(q.id, 1, "Large");

      const listing = await createTestListing();
      const attendee = await createAttendee(listing.id);

      await saveAttendeeAnswers(new Map([[attendee.id, [a1.id]]]));

      const batch = await getAttendeeAnswersBatch([attendee.id], {
        texts: false,
      });
      expect(batch.get(attendee.id)).toEqual([a1.id]);
    });

    it("batch retrieval for multiple attendees", async () => {
      const { a1, a2 } = await createQuestionWithAnswerPair("Size?", [
        "Small",
        "Large",
      ]);

      const listing = await createTestListing();
      const att1 = await createAttendee(listing.id, "Alice");
      const att2 = await createAttendee(listing.id, "Bob");

      await saveAttendeeAnswers(new Map([[att1.id, [a1.id]]]));
      await saveAttendeeAnswers(new Map([[att2.id, [a2.id]]]));

      const batch = await getAttendeeAnswersBatch([att1.id, att2.id], {
        texts: false,
      });
      expect(batch.get(att1.id)).toEqual([a1.id]);
      expect(batch.get(att2.id)).toEqual([a2.id]);
    });

    it("empty batch for no attendees", async () => {
      const batch = await getAttendeeAnswersBatch([], { texts: false });
      expect(batch.size).toBe(0);
    });

    it("only counts this listing's choices from people booked on it", async () => {
      const listing = await createTestListing();
      const other = await createTestListing();
      const {
        answers: [small],
      } = await seedQuestion({
        answers: ["Small"],
        listingIds: [listing.id, other.id],
        text: "Size?",
      });
      const {
        answers: [red],
      } = await seedQuestion({
        answers: ["Red"],
        listingIds: [other.id],
        text: "Colour?",
      });
      const mine = await createAttendee(listing.id, "Mine");
      const theirs = await createAttendee(other.id, "Theirs");
      await saveAttendeeAnswers(
        new Map([
          [mine.id, [small.id, red.id]],
          [theirs.id, [small.id]],
        ]),
      );
      const map = await readTestPart(listingChoiceAnswersPart(listing.id));
      expect(map).toEqual(new Map([[mine.id, [small.id]]]));
    });

    it("returns no choices for a listing with no answers", async () => {
      const listing = await createTestListing();
      await createAttendee(listing.id);
      const map = await readTestPart(listingChoiceAnswersPart(listing.id));
      expect(map.size).toBe(0);
    });

    it("saveAttendeeAnswers does nothing for an empty map", async () => {
      // No error thrown, no batch executed
      await expect(saveAttendeeAnswers(new Map())).resolves.toBe(undefined);
    });

    it("saveAttendeeAnswers skips inserts for an answerless attendee", async () => {
      await saveAttendeeAnswers(new Map([[1, []]]));
      const after = await getAttendeeAnswersBatch([1], { texts: false });
      expect(after.has(1)).toBe(false);
    });

    it("saveAttendeeAnswers skips answer ids whose answer was deleted", async () => {
      // An answer (and its question) can be removed between checkout and
      // finalize. A dangling answer id is dropped rather than throwing, so an
      // already-captured payment's finalize still completes instead of failing
      // repeatedly.
      const listing = await createTestListing();
      const att = await createAttendee(listing.id);
      await saveAttendeeAnswers(new Map([[att.id, [999_999]]]));
      const after = await getAttendeeAnswersBatch([att.id], { texts: false });
      expect(after.has(att.id)).toBe(false);
    });

    it("saveAttendeeAnswers replaces existing answers atomically", async () => {
      const { a2, att } = await seedAttendeeHoldingRed();

      await saveAttendeeAnswers(new Map([[att.id, [a2.id]]]));

      expect(await choiceAnswersFor(att)).toEqual([a2.id]);
    });

    it("saveAttendeeAnswers rolls back the DELETE when the INSERT fails", async () => {
      // Regression for the CodeRabbit gap on PR #1678: the delete and insert
      // used to be two committed batches, so an INSERT failure after the DELETE
      // committed left the attendee with no answers at all. Now the whole save
      // runs in one transaction, so a mid-save INSERT failure rolls the DELETE
      // back and the attendee's prior answers survive.
      const { a1, a2, att } = await seedAttendeeHoldingRed();

      await withPoisonedWrite(
        (sql) => sql.includes("INSERT INTO attendee_answers"),
        "insert boom",
      )(async () => {
        await expectRejects(
          saveAttendeeAnswers(new Map([[att.id, [a2.id]]])),
          /insert boom/,
        );
      });

      // The DELETE rolled back with the failed INSERT: a1 survives, not empty.
      expect(await choiceAnswersFor(att)).toEqual([a1.id]);
    });

    it("saveAttendeeAnswers rollback preserves a FREE-TEXT answer, not just choice ids", async () => {
      // The choice-only rollback test above can't catch free-text loss: a
      // free-text answer is interned into the strings table and referenced by
      // string_id, so a non-atomic delete-then-insert that drops the text row
      // and then fails on the re-insert loses the attendee's free-text answer
      // even though the choice path looked intact. This test seeds a free-text
      // answer, forces the INSERT to fail mid-save, and asserts the decrypted
      // text survives the rollback.
      const { attendee: att, q } = await seedFreeTextQuestion("Notes?");
      const privateKey = await getTestPrivateKey();
      await saveTextAnswers(att.id, [{ questionId: q.id, text: "Keep me" }]);
      expect((await getAttendeeTextAnswers(att.id, privateKey)).get(q.id)).toBe(
        "Keep me",
      );

      await withPoisonedWrite(
        (sql) => sql.includes("INSERT INTO attendee_answers"),
        "insert boom",
      )(async () => {
        await expectRejects(
          saveTextAnswers(att.id, [
            { questionId: q.id, text: "Should not land" },
          ]),
          /insert boom/,
        );
      });

      // The free-text answer survived the rolled-back save, not lost.
      expect((await getAttendeeTextAnswers(att.id, privateKey)).get(q.id)).toBe(
        "Keep me",
      );
    });

    it("saves text-only answers and decrypts them for editing", async () => {
      const { attendee, q } = await seedFreeTextQuestion();

      await saveTextAnswers(attendee.id, [
        { questionId: q.id, text: "Front row please" },
      ]);

      const textAnswers = await textAnswersOf(attendee.id);
      expect(textAnswers.get(q.id)).toBe("Front row please");

      const strings = await queryAll<{ created: string; used_count: number }>(
        sql`SELECT created, used_count FROM strings`,
      );
      expect(strings.map((row) => row.used_count)).toEqual([1]);
      expect(Number.isNaN(Date.parse(strings[0]!.created))).toBe(false);
    });

    it("deduplicates repeated text answers by question before saving", async () => {
      const { attendee, q } = await seedFreeTextQuestion();

      await saveTextAnswers(attendee.id, [
        { questionId: q.id, text: "First answer" },
        { questionId: q.id, text: "Final answer" },
      ]);

      const textAnswers = await textAnswersOf(attendee.id);
      expect(textAnswers.get(q.id)).toBe("Final answer");

      expect(await stringUsedCounts()).toEqual([1]);
    });

    it("re-saving an unchanged sole-user text answer keeps it readable", async () => {
      // Regression: strings used to be resolved before the per-attendee delete,
      // so a sole user re-saving the same text had its string dropped by the
      // delete trigger and the re-insert pointed at a now-missing row.
      const { attendee: att, q } = await seedFreeTextQuestion("Notes?");
      const keepMe = [{ questionId: q.id, text: "Keep me" }];

      await saveTextAnswers(att.id, keepMe);
      await saveTextAnswers(att.id, keepMe);

      const textAnswers = await textAnswersOf(att.id);
      expect(textAnswers.get(q.id)).toBe("Keep me");
    });

    it("deduplicates identical text answers and leaves freed rows for the pruner", async () => {
      const q = await createQuestion("Dietary needs?", {
        displayType: "free_text",
      });
      const listing = await createTestListing();
      const att1 = await createAttendee(listing.id, "Alice");
      const att2 = await createAttendee(listing.id, "Bob");
      const answerSet = {
        answerIds: [],
        textAnswers: [{ questionId: q.id, text: "Vegan" }],
      };

      await saveAttendeeAnswers(
        new Map([
          [att1.id, answerSet],
          [att2.id, answerSet],
        ]),
      );

      expect(await stringUsedCounts()).toEqual([2]);

      // Freeing the last reference leaves the row for the age-based pruner.
      for (const [attendee, expected] of [
        [att1, 1],
        [att2, 0],
      ] as const) {
        await saveAttendeeAnswers(new Map([[attendee.id, []]]));
        expect(await stringUsedCounts()).toEqual([expected]);
      }

      // Once aged past retention, the pruner deletes the unused row.
      await execute(
        sql`UPDATE strings SET created = '2000-01-01T00:00:00Z' WHERE used_count = 0`,
      );
      await runDatabasePruning();
      expect(await queryAll(sql`SELECT id FROM strings`)).toEqual([]);
    });

    it("skips a text answer whose question was deleted at finalize", async () => {
      // A free-text question can be deleted between checkout and finalize; the
      // signed metadata still references it, but inserting would create an
      // orphan row whose plaintext the admin UI can never surface, so it is
      // dropped.
      const listing = await createTestListing();
      const att = await createAttendee(listing.id);
      await saveTextAnswers(att.id, [{ questionId: 999_999, text: "orphan" }]);
      const texts = await getAttendeeTextAnswers(
        att.id,
        await getTestPrivateKey(),
      );
      expect(texts.size).toBe(0);
    });

    it("reads only the answers for the whole booking, and none of the answers for each listing", async () => {
      const listing = await createTestListing({ name: "Disco A" });
      const att = await createAttendee(listing.id);
      const note = await createQuestion("Note", { displayType: "free_text" });
      const { question: pupil } = await seedListingLevelQuestion([listing.id]);
      await saveAttendeeAnswers(
        new Map([
          [
            att.id,
            {
              answerIds: [],
              lineAnswers: [testLineAnswer(listing.id, pupil.id, "Ava")],
              textAnswers: [{ questionId: note.id, text: "Nut allergy" }],
            },
          ],
        ]),
      );

      expect(
        await getAttendeeTextAnswers(att.id, await getTestPrivateKey()),
      ).toEqual(new Map([[note.id, "Nut allergy"]]));
    });

    it("saveAttendeeAnswers with empty answerIds clears answers", async () => {
      const q = await createQuestion("Colour?");
      const a1 = await addAnswer(q.id, 0, "Red");

      const listing = await createTestListing();
      const att = await createAttendee(listing.id);
      await saveAttendeeAnswers(new Map([[att.id, [a1.id]]]));

      await saveAttendeeAnswers(new Map([[att.id, []]]));

      const after = await getAttendeeAnswersBatch([att.id], { texts: false });
      expect(after.has(att.id)).toBe(false);
    });
  });
});
