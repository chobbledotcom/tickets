import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { queryAll } from "#db/client.ts";
import { bookedAnswersPart } from "#db/questions/attendee-answers/at-booking.ts";
import {
  attendeeQuestionDataPart,
  attendeeTextAnswersPart,
} from "#db/questions/attendee-answers/reads.ts";
import { listingQuestions } from "#db/questions/queries.ts";
import { sql } from "#db/sql.ts";
import {
  addAnswer,
  assignQuestion,
  createQuestion,
} from "#test/shared/db/questions/helpers.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { attendeeAnswerIds } from "#test-utils/attendees/helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createBooking } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { stringUsedCounts } from "#test-utils/db-helpers/questions.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

/** A listing that asks a choice question and a free-text question, both
 * answered in the body — the shared fixture behind the answers tests. */
const seedAnsweringListing = async (name: string) => {
  const listing = await createTestListing({ maxAttendees: 10, name });
  const { answer: veggie, question: meal } = await assignQuestion(
    listing.id,
    "Meal?",
    "Veggie",
  );
  const allergies = await createQuestion("Allergies?", {
    displayType: "free_text",
  });
  await listingQuestions.setIds(listing.id, [meal.id, allergies.id]);
  return { allergies, listing, meal, veggie };
};

describeWithEnv(
  "Admin API - POST /api/admin/attendees answers",
  { db: true, triggers: true },
  () => {
    const seedBookedAnswers = async (listingName: string) => {
      const seeded = await seedAnsweringListing(listingName);
      const created = await assertJson(
        createBooking(seeded.listing.id, {
          answers: [
            { answerId: seeded.veggie.id, questionId: seeded.meal.id },
            { freeText: "Peanuts", questionId: seeded.allergies.id },
          ],
        }),
        201,
      );
      return { ...seeded, attendeeId: created.attendee.id as number };
    };

    it("a choice answer and a free-text answer land and show on the attendee page", async () => {
      const { allergies, attendeeId, listing, veggie } =
        await seedBookedAnswers("Answer Fair");

      const privateKey = await getTestPrivateKey();
      expect(await attendeeAnswerIds(attendeeId)).toEqual([veggie.id]);
      expect(
        (
          await readTestPart(attendeeTextAnswersPart(attendeeId, privateKey))
        ).get(allergies.id),
      ).toBe("Peanuts");

      // The admin attendee page's own loader shows both answers.
      const page = await readTestPart(
        attendeeQuestionDataPart([listing.id], [attendeeId], privateKey),
      );
      expect(page?.attendeeAnswerMap.get(attendeeId)).toEqual([veggie.id]);
      expect(page?.textAnswerMap?.get(attendeeId)?.get(allergies.id)).toBe(
        "Peanuts",
      );
    });

    it("opens only the answers for the requested listing of a shared booking", async () => {
      const day = await seedAnsweringListing("Day");
      const night = await seedAnsweringListing("Night");
      const created = await assertJson(
        createBooking(day.listing.id, {
          answers: [day, night].flatMap(
            ({ meal, veggie, allergies, listing }) => [
              { answerId: veggie.id, questionId: meal.id },
              { freeText: listing.name, questionId: allergies.id },
            ],
          ),
          lines: [day, night].map(({ listing }) => ({
            listingId: listing.id,
            quantity: 1,
          })),
        }),
        201,
      );
      const id: number = created.attendee.id;
      const key = await getTestPrivateKey();
      for (const { listing, allergies, veggie } of [day, night]) {
        const data = await readTestPart(
          attendeeQuestionDataPart([listing.id], [id], key),
        );
        expect(data?.attendeeAnswerMap.get(id)).toEqual([veggie.id]);
        expect(data?.textAnswerMap?.get(id)).toEqual(
          new Map([[allergies.id, listing.name]]),
        );
      }
    });

    it("the answers_at_booking snapshot matches the written answers", async () => {
      const { allergies, attendeeId, meal, veggie } =
        await seedBookedAnswers("Snapshot Fair");

      // One snapshot row per answered question, with the choice and the text
      // in their own columns.
      const rows = await queryAll<{
        answer_id: number | null;
        free_text: string | null;
        free_text_index: string | null;
        question_id: number;
      }>(
        sql`SELECT question_id, answer_id, free_text, free_text_index FROM answers_at_booking WHERE attendee_id = ${attendeeId}`,
      );
      expect(rows).toHaveLength(2);
      const choice = rows.find((row) => row.question_id === meal.id)!;
      expect(choice.answer_id).toBe(veggie.id);
      expect(choice.free_text).toBeNull();
      const text = rows.find((row) => row.question_id === allergies.id)!;
      expect(text.answer_id).toBeNull();
      expect(text.free_text).not.toBeNull();
      expect(text.free_text_index).not.toBeNull();

      // Decrypted, every answer the booking wrote reads back unchanged.
      const booked = await readTestPart(
        bookedAnswersPart(attendeeId, getTestPrivateKey),
      );
      expect(booked).toHaveLength(2);
      const mealRow = booked.find((row) => row.questionId === meal.id)!;
      expect(mealRow.answer).toBe("Veggie");
      expect(mealRow.answerAtBooking).toBe("Veggie");
      expect(mealRow.changed).toBe(false);
      const allergyRow = booked.find((row) => row.questionId === allergies.id)!;
      expect(allergyRow.answer).toBe("Peanuts");
      expect(allergyRow.answerAtBooking).toBe("Peanuts");
      expect(allergyRow.changed).toBe(false);
    });

    it("an answerless create still records the questions the booking was asked", async () => {
      const { allergies, listing, meal } =
        await seedAnsweringListing("Blank Fair");
      const created = await assertJson(
        createBooking(listing.id, { name: "No Answers" }),
        201,
      );
      const attendeeId = created.attendee.id as number;

      const rows = await queryAll<{
        answer_id: number | null;
        question_id: number;
      }>(
        sql`SELECT question_id, answer_id FROM answers_at_booking WHERE attendee_id = ${attendeeId}`,
      );
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((row) => row.question_id))).toEqual(
        new Set([meal.id, allergies.id]),
      );
      for (const row of rows) expect(row.answer_id).toBeNull();

      const booked = await readTestPart(
        bookedAnswersPart(attendeeId, getTestPrivateKey),
      );
      expect(booked).toHaveLength(2);
      for (const row of booked) {
        expect(row.answer).toBeNull();
        expect(row.answerAtBooking).toBeNull();
        expect(row.changed).toBe(false);
      }
    });

    it("a repeated free text reuses its strings row: the used count rises, no duplicate row", async () => {
      const { allergies, listing } = await seedAnsweringListing("Dedup Fair");
      for (const name of ["Vegan One", "Vegan Two"]) {
        await assertJson(
          createBooking(listing.id, {
            answers: [{ freeText: "Vegan", questionId: allergies.id }],
            name,
          }),
          201,
        );
      }

      expect(await stringUsedCounts()).toEqual([2]);
    });

    it("an assign_all question is answerable without a per-listing link", async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Assign All Fair",
      });
      const meal = await createQuestion("Meal?", { assignAll: true });
      const veggie = await addAnswer(meal.id, 0, "Veggie");

      const created = await assertJson(
        createBooking(listing.id, {
          answers: [{ answerId: veggie.id, questionId: meal.id }],
        }),
        201,
      );
      const attendeeId = created.attendee.id as number;
      expect(await attendeeAnswerIds(attendeeId)).toEqual([veggie.id]);
      // The snapshot records the assign-all question too.
      const booked = await readTestPart(
        bookedAnswersPart(attendeeId, getTestPrivateKey),
      );
      expect(booked).toHaveLength(1);
      expect(booked[0]!.answer).toBe("Veggie");
    });
  },
);
