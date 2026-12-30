import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute, getDb } from "#db/client.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { attendeeTextAnswersPart } from "#db/questions/attendee-answers/reads.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import type { CreatedEntry } from "#features/api/payment-processing/create.ts";
import { paidBookingTail } from "#features/api/payment-processing/tail.ts";
import { bookingIntent } from "#test/features/api/payment-processing/index/helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { createQuestionWithAnswer } from "#test-utils/db-helpers/questions.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

const bookedEntry = async (): Promise<CreatedEntry> => {
  const listing = await createTestListing({ maxAttendees: 5 });
  const attendee = await createTestAttendee(
    listing.id,
    listing.slug,
    "Answer buyer",
    "answers@example.com",
  );
  const loaded = await getListingWithCount(listing.id);
  if (loaded === null) throw new Error(`Listing ${listing.id} was not created`);
  return { attendee, listing: loaded };
};

/** Run the tail statements the way the create batch does, resolving the
 * booking's one attendee from its own ticket token. */
const rideTail = async (
  entry: CreatedEntry,
  answers: Parameters<typeof bookingIntent>[1],
) => {
  const tail = await paidBookingTail({
    codeSpecs: [],
    intent: bookingIntent([{ e: entry.listing.id, p: 0, q: 1 }], answers),
    listings: [entry.listing],
    modifierApplications: [],
  });
  for (const statement of tail.ride(entry.attendee.ticket_token_index)) {
    await execute(statement);
  }
  return (
    await getDb().execute(
      sql`SELECT question_id, answer_id, string_id FROM attendee_answers WHERE attendee_id = ${entry.attendee.id}`,
    )
  ).rows;
};

describeWithEnv("paid booking answer saves", { db: true }, () => {
  it("saves a choice answer missing from the paid-order snapshot", async () => {
    const entry = await bookedEntry();
    const { answerId, questionId } = await createQuestionWithAnswer();
    const saved = await rideTail(entry, {
      listingAnswerIds: { [entry.listing.id]: [answerId] },
    });
    expect(saved).toEqual([
      { answer_id: answerId, question_id: questionId, string_id: null },
    ]);
  });

  it("saves a text answer missing from the paid-order snapshot", async () => {
    const entry = await bookedEntry();
    const question = await records.questions.insert({
      displayType: "free_text",
      text: "Add detail",
    });
    const saved = await rideTail(entry, {
      textAnswers: {
        booking: [{ questionId: question.id, text: "The saved detail" }],
        lines: [],
      },
    });
    expect(saved).toEqual([
      {
        answer_id: null,
        question_id: question.id,
        string_id: expect.any(Number),
      },
    ]);
    const texts = await readTestPart(
      attendeeTextAnswersPart(entry.attendee.id, await getTestPrivateKey()),
    );
    expect(texts.get(question.id)).toBe("The saved detail");
  });
});

describeWithEnv("paid booking answers at booking", { db: true }, () => {
  const recorded = async (entry: CreatedEntry) =>
    (
      await getDb().execute(
        sql`SELECT question_id, answer_id FROM answers_at_booking WHERE attendee_id = ${entry.attendee.id}`,
      )
    ).rows;

  it("records the chosen answer as the answer at booking", async () => {
    const entry = await bookedEntry();
    const { answerId, questionId } = await createQuestionWithAnswer([
      entry.listing.id,
    ]);
    await rideTail(entry, {
      listingAnswerIds: { [entry.listing.id]: [answerId] },
    });
    expect(await recorded(entry)).toEqual([
      { answer_id: answerId, question_id: questionId },
    ]);
  });

  it("records the asked questions of an order that answered none", async () => {
    const entry = await bookedEntry();
    const { questionId } = await createQuestionWithAnswer([entry.listing.id]);
    await rideTail(entry, {});
    expect(await recorded(entry)).toEqual([
      { answer_id: null, question_id: questionId },
    ]);
  });
});
