import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  questionDisplayTypeError,
  requireQuestionDisplayType,
} from "#db/question-types.ts";
import { choiceAnswersPart } from "#db/questions/attendee-answers/reads.ts";
import { deleteAnswer, deleteQuestion } from "#db/questions/delete.ts";
import {
  getAllQuestionsWithAnswers,
  getQuestionWithAnswers,
  listingQuestions,
  listingQuestionsPart,
} from "#db/questions/queries.ts";
import { records } from "#db/record-table.ts";
import {
  addAnswer,
  createAttendee,
  createQuestion,
  createQuestionWithAnswers,
} from "#test/shared/db/questions/helpers.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

describeWithEnv(
  "custom questions > questions and answers",
  { db: true },
  () => {
    describe("questions CRUD", () => {
      it("rejects unsupported display types", () => {
        expect(() => requireQuestionDisplayType("dropdown")).toThrow(
          questionDisplayTypeError,
        );
      });

      it("creates and retrieves a question", async () => {
        const q = await createQuestion("Favourite colour?");
        expect(q.id).toBeGreaterThan(0);

        const found = await records.questions.find(q.id);
        expect(found).not.toBeNull();
        expect(found!.text).toBe("Favourite colour?");
      });

      it("updates a question", async () => {
        const q = await createQuestion("Old text");
        await records.questions.update(q.id, { text: "New text" });
        const found = await records.questions.find(q.id);
        expect(found!.text).toBe("New text");
      });

      it("deletes a question and cascades", async () => {
        const q = await createQuestion("To delete");
        const a = await addAnswer(q.id, 0, "Opt A");

        const listing = await createTestListing();
        await listingQuestions.setIds(listing.id, [q.id]);

        const attendee = await createAttendee(listing.id);
        await saveAttendeeAnswers(new Map([[attendee.id, [a.id]]]));

        await deleteQuestion(q.id);

        expect(await getAllQuestionsWithAnswers()).toEqual([]);
        expect(await readTestPart(listingQuestionsPart(listing.id))).toEqual(
          [],
        );
        const answers = await readTestPart(choiceAnswersPart([attendee.id]));
        // The delete removed the only answer row, so no attendee has answers.
        expect(answers).toEqual(new Map());
      });
    });
    describe("answers CRUD", () => {
      it("creates answers for a question", async () => {
        const q = await createQuestionWithAnswers("Size?", ["Small", "Large"]);

        const withAnswers = await getQuestionWithAnswers(q.id);
        expect(withAnswers!.answers.map((answer) => answer.text)).toEqual([
          "Small",
          "Large",
        ]);
      });

      it("deletes a single answer", async () => {
        const q = await createQuestion("Size?");
        const small = await addAnswer(q.id, 0, "Small");
        await addAnswer(q.id, 1, "Large");

        await deleteAnswer(small.id);

        const withAnswers = await getQuestionWithAnswers(q.id);
        expect(withAnswers!.answers).toHaveLength(1);
        expect(withAnswers!.answers[0]!.text).toBe("Large");
      });
    });
  },
);
