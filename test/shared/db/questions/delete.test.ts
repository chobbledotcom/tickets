import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { queryAll } from "#db/client.ts";
import { deleteAnswer, deleteQuestion } from "#db/questions/delete.ts";
import { listingQuestions } from "#db/questions/queries.ts";
import { sql, sqlName } from "#db/sql.ts";
import {
  addAnswer,
  createAttendee,
  createQuestion,
  createQuestionWithAnswers,
} from "#test/shared/db/questions/helpers.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

/** How many rows one table holds, so a delete's reach is visible. */
const countIn = async (table: string): Promise<number> => {
  const rows = await queryAll<{ total: number }>(
    sql`SELECT COUNT(*) AS total FROM ${sqlName(table)}`,
  );
  return rows[0]!.total;
};

/** A question with two answers, assigned to a listing, one answer chosen. */
const seedAnsweredQuestion = async () => {
  const question = await createQuestion("Size?");
  const chosen = await addAnswer(question.id, 0, "S");
  await addAnswer(question.id, 1, "M");
  const listing = await createTestListing();
  await listingQuestions.setIds(listing.id, [question.id]);
  const attendee = await createAttendee(listing.id);
  await saveAttendeeAnswers(new Map([[attendee.id, [chosen.id]]]));
  return { attendee, chosen, question };
};

describeWithEnv("db > questions > delete", { db: true }, () => {
  describe("deleteQuestion", () => {
    it("removes the question", async () => {
      const { question } = await seedAnsweredQuestion();
      await deleteQuestion(question.id);
      expect(await countIn("questions")).toBe(0);
    });

    it("leaves no answer row, whether saved before or after the delete", async () => {
      const { attendee, chosen, question } = await seedAnsweredQuestion();
      await deleteQuestion(question.id);
      expect(await countIn("attendee_answers")).toBe(0);
      await saveAttendeeAnswers(new Map([[attendee.id, [chosen.id]]]));
      expect(await countIn("attendee_answers")).toBe(0);
    });

    it("takes its answers, its selections and its listing links with it", async () => {
      const { question } = await seedAnsweredQuestion();
      await deleteQuestion(question.id);
      expect(await countIn("answers")).toBe(0);
      expect(await countIn("attendee_answers")).toBe(0);
      expect(await countIn("listing_questions")).toBe(0);
    });

    it("leaves another question's rows alone", async () => {
      const { question } = await seedAnsweredQuestion();
      const other = await createQuestionWithAnswers("Colour?", ["Red"]);
      await deleteQuestion(question.id);
      expect(await countIn("questions")).toBe(1);
      expect(await countIn("answers")).toBe(1);
      expect(other.id).toBeGreaterThan(0);
    });
  });

  describe("deleteAnswer", () => {
    it("removes the answer and the selections pointing at it", async () => {
      const { chosen } = await seedAnsweredQuestion();
      await deleteAnswer(chosen.id);
      expect(await countIn("answers")).toBe(1);
      expect(await countIn("attendee_answers")).toBe(0);
    });

    it("leaves the question it belonged to standing", async () => {
      const { chosen } = await seedAnsweredQuestion();
      await deleteAnswer(chosen.id);
      expect(await countIn("questions")).toBe(1);
    });

    it("leaves the question's listing links alone", async () => {
      const { chosen } = await seedAnsweredQuestion();
      await deleteAnswer(chosen.id);
      expect(await countIn("listing_questions")).toBe(1);
    });

    it("reports whether the answer existed", async () => {
      const { chosen } = await seedAnsweredQuestion();
      expect(await deleteAnswer(chosen.id)).toBe(true);
      expect(await deleteAnswer(chosen.id)).toBe(false);
    });
  });
});
