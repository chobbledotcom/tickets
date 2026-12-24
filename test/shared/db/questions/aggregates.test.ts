import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { queryOne } from "#db/client.ts";
import {
  answerAggregates,
  answerEditPart,
  answerSelectionTotalsPart,
  getAnswerAggregateRecalculationOrNull,
  setAnswerModifier,
} from "#db/questions/aggregates.ts";
import { sql } from "#db/sql.ts";
import {
  addAnswer,
  createAttendee,
  createQuestion,
} from "#test/shared/db/questions/helpers.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

/** A question with two answers, the first picked once, then that answer's
 * stored total pushed off the truth so every check starts from real drift. */
const questionWithADriftedTotal = async () => {
  const listing = await createTestListing();
  const question = await createQuestion("Size?");
  const small = await addAnswer(question.id, 0, "S");
  const large = await addAnswer(question.id, 1, "L");
  const attendee = await createAttendee(listing.id);
  await saveAttendeeAnswers(
    new Map([[attendee.id, { answerIds: [small.id], textAnswers: [] }]]),
  );
  await answerAggregates.update(small.id, { timesSelected: 42 });
  return { large, question, small };
};

const storedTotal = async (answerId: number): Promise<number | undefined> =>
  (
    await queryOne<{ times_selected: number }>(
      sql`SELECT times_selected FROM answers WHERE id = ${answerId}`,
    )
  )?.times_selected;

const readSelectionTotals = (questionIds: number[]) =>
  readTestPart(answerSelectionTotalsPart(questionIds));

describeWithEnv("db > answer aggregates", { db: true }, () => {
  describe("answerSelectionTotalsPart", () => {
    it("keys every answer of the question by its stored total", async () => {
      const { question, small, large } = await questionWithADriftedTotal();
      expect(await readSelectionTotals([question.id])).toEqual(
        new Map([
          [small.id, 42],
          [large.id, 0],
        ]),
      );
    });

    it("is empty for a question with no answers", async () => {
      const question = await createQuestion("Nothing?");
      expect(await readSelectionTotals([question.id])).toEqual(new Map());
    });

    it("reads the answers of every question in one map", async () => {
      const { large, question, small } = await questionWithADriftedTotal();
      const other = await createQuestion("Colour?");
      const red = await addAnswer(other.id, 0, "Red");
      await answerAggregates.update(red.id, { timesSelected: 7 });

      // The answers of both questions answer in one map, keyed by answer id.
      const totals = await readSelectionTotals([question.id, other.id]);
      expect([...totals].sort(([left], [right]) => left - right)).toEqual([
        [small.id, 42],
        [large.id, 0],
        [red.id, 7],
      ]);
      expect(await readSelectionTotals([])).toEqual(new Map());
    });
  });

  describe("getAnswerAggregateRecalculationOrNull", () => {
    it("pairs the stored total with the one counted from attendees", async () => {
      const { small } = await questionWithADriftedTotal();
      expect(await getAnswerAggregateRecalculationOrNull(small.id)).toEqual({
        timesSelected: { current: 42, recalculated: 1 },
      });
    });

    it("counts zero for an answer nobody picked", async () => {
      const { large } = await questionWithADriftedTotal();
      expect(await getAnswerAggregateRecalculationOrNull(large.id)).toEqual({
        timesSelected: { current: 0, recalculated: 0 },
      });
    });
  });

  describe("answerAggregates", () => {
    it("update writes the total, and only for the named answer", async () => {
      const { small, large } = await questionWithADriftedTotal();
      await answerAggregates.update(large.id, { timesSelected: 7 });
      expect(await storedTotal(large.id)).toBe(7);
      expect(await storedTotal(small.id)).toBe(42);
    });

    it("reset rebuilds the total from the attendee answers", async () => {
      const { small } = await questionWithADriftedTotal();
      await answerAggregates.reset(small.id, ["timesSelected"]);
      expect(await storedTotal(small.id)).toBe(1);
    });

    it("reset changes nothing when no column is named", async () => {
      const { small } = await questionWithADriftedTotal();
      await answerAggregates.reset(small.id, []);
      expect(await storedTotal(small.id)).toBe(42);
    });
  });

  describe("the modifier an answer triggers", () => {
    it("is null until one is set", async () => {
      const { small } = await questionWithADriftedTotal();
      expect(await readTestPart(answerEditPart(small.id))).toEqual({
        modifierId: null,
        timesSelected: { current: 42, recalculated: 1 },
      });
    });

    it("is read back after it is set, and cleared by null", async () => {
      const { small } = await questionWithADriftedTotal();
      await setAnswerModifier(small.id, 3);
      expect((await readTestPart(answerEditPart(small.id))).modifierId).toBe(3);
      await setAnswerModifier(small.id, null);
      expect(
        (await readTestPart(answerEditPart(small.id))).modifierId,
      ).toBeNull();
    });

    it("is set for the named answer alone", async () => {
      const { small, large } = await questionWithADriftedTotal();
      await setAnswerModifier(small.id, 3);
      expect(await readTestPart(answerEditPart(large.id))).toEqual({
        modifierId: null,
        timesSelected: { current: 0, recalculated: 0 },
      });
    });
  });
});
