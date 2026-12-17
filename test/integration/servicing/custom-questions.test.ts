/** Service events keep answers unless an edit supplies a replacement set. */
import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { queryAll } from "#db/client.ts";
import { getQuestionsWithListingIds } from "#db/questions/queries.ts";
import { sql } from "#db/sql.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { seedQuestion } from "#test-utils/db-helpers/question-seeds.ts";
import {
  createServicingHold,
  updateServicingEvent,
} from "#test-utils/servicing.ts";

/** Attach a single radio "Boiler model?" question to a listing. */
const attachQuestion = async (
  listingId: number,
): Promise<{ questionId: number; answerId: number }> => {
  const {
    answers: [answer],
    question,
  } = await seedQuestion({
    answers: ["Vaillant"],
    listingIds: [listingId],
    text: "Boiler model?",
  });
  return { answerId: answer.id, questionId: question.id };
};

const answersFor = (attendeeId: number) =>
  queryAll<{ question_id: number; answer_id: number }>(
    sql`SELECT question_id, answer_id FROM attendee_answers WHERE attendee_id = ${attendeeId}`,
  );

/** Listing "L" with a "Boiler model?" question and a servicing hold that already
 *  answered it — the fixture for the create-saved and edit-loaded answer tests. */
const listingWithAnsweredHold = async () => {
  const listing = await createTestListing({ maxAttendees: 10, name: "L" });
  const { questionId, answerId } = await attachQuestion(listing.id);
  const { id } = await createServicingHold({
    listing: { name: "L" },
    questionAnswers: [{ answerId }],
  });
  return { answerId, id, listing, questionId };
};

describeWithEnv("servicing §11 — custom questions", { db: true }, () => {
  it("create-mode loader returns the selected listings' questions (no attendee id)", async () => {
    const listing = await createTestListing({ maxAttendees: 10, name: "L" });
    const { questionId } = await attachQuestion(listing.id);
    const { questions } = await getQuestionsWithListingIds([listing.id]);
    assertArrayIncludes(
      questions.map((q) => q.id),
      [questionId],
    );
  });

  it("answers entered at creation are saved against the new servicing id", async () => {
    const { id, listing, questionId, answerId } =
      await listingWithAnsweredHold();
    expect(await answersFor(id)).toEqual([
      { answer_id: answerId, question_id: questionId },
    ]);
    expect(await getAttendeeActivityLog(id)).toMatchObject([
      {
        attendeeId: id,
        listingId: listing.id,
        message: "Service event 'Boiler Service' created",
      },
    ]);
  });

  it("an edit replaces the answers and an explicit empty set clears them", async () => {
    const { id, listing } = await listingWithAnsweredHold();
    const { answerId, questionId } = await attachQuestion(listing.id);
    const input = {
      bookings: [{ listingId: listing.id, quantity: 2 }],
      name: "Two boilers",
    };
    await updateServicingEvent(id, {
      ...input,
      questionAnswers: [{ answerId }],
    });
    expect(await answersFor(id)).toEqual([
      { answer_id: answerId, question_id: questionId },
    ]);
    await updateServicingEvent(id, { ...input, questionAnswers: [] });
    expect(await answersFor(id)).toEqual([]);
  });

  it("saving a servicing event without questionAnswers preserves existing answers", async () => {
    const { id, listing, answerId, questionId } =
      await listingWithAnsweredHold();
    await updateServicingEvent(id, {
      bookings: [{ listingId: listing.id, quantity: 1 }],
      name: "Boiler Service Updated",
    });
    const rows = await answersFor(id);
    expect(rows.length).toBe(1);
    expect(rows[0]?.answer_id).toBe(answerId);
    expect(rows[0]?.question_id).toBe(questionId);
  });
});
