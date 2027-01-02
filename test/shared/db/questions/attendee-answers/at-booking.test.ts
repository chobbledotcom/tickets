import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { deleteAttendee } from "#db/attendees/delete.ts";
import { execute, queryAll } from "#db/client.ts";
import {
  bookedAnswersPart,
  bookedAnswersTail,
  changedAnswersPart,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  type AttendeeAnswerSet,
  prepareAttendeeAnswerSave,
} from "#db/questions/attendee-answers/save.ts";
import { deleteQuestion } from "#db/questions/delete.ts";
import { listingQuestions } from "#db/questions/queries.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import {
  addAnswer,
  createAttendee,
  createQuestion,
  seedChoiceAndTextQuestions,
} from "#test/shared/db/questions/helpers.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { runUpgradeFromRelease } from "#test-utils/migrations.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withTestSession } from "#test-utils/session.ts";
import { reloadSettings } from "#test-utils/settings-accessors.ts";

const attendeesWithChangedAnswers = (ids: number[]) =>
  readTestPart(changedAnswersPart(ids));

/** A listing asking a choice question (Small or Large) and a free-text
 * question, with one attendee booked on it. */
const seedBooking = async () => {
  const { large, listing, notes, size, small } =
    await seedChoiceAndTextQuestions();
  const attendee = await createAttendee(listing.id);
  // Book the answers the way the create batch does: the answer save and the
  // answers-at-booking record, keyed by the batch's own ticket token.
  const book = async (answers: AttendeeAnswerSet) => {
    const tail = bookedAnswersTail(
      await prepareAttendeeAnswerSave(new Map([[0, answers]])),
      [listing.id],
    );
    for (const statement of tail(attendee.ticket_token_index)) {
      await execute(statement);
    }
  };
  const edit = (answers: AttendeeAnswerSet) =>
    saveAttendeeAnswers(new Map([[attendee.id, answers]]));
  return { attendee, book, edit, large, listing, notes, size, small };
};

const recordRows = (attendeeId: number) =>
  queryAll<{ question_id: number; answer_id: number | null }>(
    sql`SELECT question_id, answer_id FROM answers_at_booking
     WHERE attendee_id = ${attendeeId} ORDER BY question_id`,
  );

const bookedAnswers = (attendeeId: number) =>
  withTestSession(() => readTestPart(bookedAnswersPart(attendeeId)));

const recordedQuestionIds = async (attendeeId: number): Promise<number[]> =>
  (await recordRows(attendeeId)).map((row) => row.question_id);

/** A booking that picked Small, which an admin then changed to Large. */
const seedSmallChangedToLarge = async () => {
  const seeded = await seedBooking();
  await seeded.book({ answerIds: [seeded.small.id] });
  await seeded.edit({ answerIds: [seeded.large.id] });
  return seeded;
};

const expectedSizeAndNotes = (sizeId: number, notesId: number) => [
  {
    answer: "Small",
    answerAtBooking: "Small",
    askedAs: "Size?",
    changed: false,
    changesPrice: false,
    question: "Size?",
    questionId: sizeId,
  },
  {
    answer: null,
    answerAtBooking: null,
    askedAs: "Notes?",
    changed: false,
    changesPrice: false,
    question: "Notes?",
    questionId: notesId,
  },
];

describeWithEnv("db > attendee answers > at booking", { db: true }, () => {
  it("records every question the listing asked, answered or blank", async () => {
    const { attendee, book, notes, size, small } = await seedBooking();
    await book({ answerIds: [small.id] });

    expect(await bookedAnswers(attendee.id)).toEqual(
      expectedSizeAndNotes(size.id, notes.id),
    );
  });

  it("records the questions of a booking that gave no answers", async () => {
    const { attendee, book, notes, size } = await seedBooking();
    await book({ answerIds: [] });

    expect(await recordRows(attendee.id)).toEqual([
      { answer_id: null, question_id: size.id },
      { answer_id: null, question_id: notes.id },
    ]);
  });

  it("records an assign-all question and skips one the listing does not ask", async () => {
    const { attendee, book, notes, size } = await seedBooking();
    const everyone = await createQuestion("Everyone?", {
      answerLevel: "booking",
      assignAll: true,
      displayType: "free_text",
    });
    await createQuestion("Elsewhere?", { displayType: "free_text" });
    await book({ answerIds: [] });

    expect(await recordedQuestionIds(attendee.id)).toEqual([
      size.id,
      notes.id,
      everyone.id,
    ]);
  });

  it("skips a choice question with no active answer, because the form hides it", async () => {
    const { attendee, book, listing, notes, size } = await seedBooking();
    const retired = await createQuestion("Retired?");
    await addAnswer(retired.id, 0, "Gone", { active: false });
    await listingQuestions.setIds(listing.id, [size.id, notes.id, retired.id]);
    await book({ answerIds: [] });

    expect(await recordedQuestionIds(attendee.id)).toEqual([size.id, notes.id]);
  });

  it("keeps the first record when the booking saves again", async () => {
    const { attendee, book, large, size, small } = await seedBooking();
    await book({ answerIds: [small.id] });
    await book({ answerIds: [large.id] });

    expect((await recordRows(attendee.id))[0]).toEqual({
      answer_id: small.id,
      question_id: size.id,
    });
  });

  it("an admin edit changes the answer but not the record", async () => {
    const { attendee } = await seedSmallChangedToLarge();

    const [row] = await bookedAnswers(attendee.id);
    expect(row).toMatchObject({
      answer: "Large",
      answerAtBooking: "Small",
      changed: true,
    });
    expect(await attendeesWithChangedAnswers([attendee.id])).toEqual(
      new Set([attendee.id]),
    );
  });

  it("an admin answer to a question left blank counts as changed", async () => {
    const { attendee, book, edit, notes } = await seedBooking();
    await book({ answerIds: [] });
    await edit({
      answerIds: [],
      textAnswers: [{ questionId: notes.id, text: "Late" }],
    });

    expect((await bookedAnswers(attendee.id))[1]).toMatchObject({
      answer: "Late",
      answerAtBooking: null,
      changed: true,
      questionId: notes.id,
    });
  });

  it("compares free text by its words, not by its stored copy", async () => {
    const { attendee, book, edit, notes } = await seedBooking();
    const typed = (text: string) => ({
      answerIds: [],
      textAnswers: [{ questionId: notes.id, text }],
    });
    await book(typed("Peanuts"));
    await edit(typed("Peanuts"));
    expect(await attendeesWithChangedAnswers([attendee.id])).toEqual(new Set());

    await edit(typed("Shellfish"));
    expect((await bookedAnswers(attendee.id))[1]).toMatchObject({
      answer: "Shellfish",
      answerAtBooking: "Peanuts",
      changed: true,
    });
  });

  it("an answer to a question the booking did not ask counts as changed", async () => {
    const { attendee, book, edit, small } = await seedBooking();
    const later = await createQuestion("Later?", { displayType: "free_text" });
    await book({ answerIds: [small.id] });
    await edit({
      answerIds: [small.id],
      textAnswers: [{ questionId: later.id, text: "Added" }],
    });

    expect((await bookedAnswers(attendee.id))[2]).toEqual({
      answer: "Added",
      answerAtBooking: null,
      askedAs: null,
      changed: true,
      changesPrice: false,
      question: "Later?",
      questionId: later.id,
    });
  });

  it("keeps the wording at booking when the operator edits it", async () => {
    const { attendee, book, size, small } = await seedBooking();
    await book({ answerIds: [small.id] });
    await records.questions.update(size.id, {
      displayType: "radio",
      text: "Shirt size?",
    });
    await records.answers.update(small.id, { text: "S" });

    expect((await bookedAnswers(attendee.id))[0]).toMatchObject({
      answer: "S",
      answerAtBooking: "Small",
      askedAs: "Size?",
      changed: false,
      question: "Shirt size?",
    });
  });

  it("keeps a deleted question's row and does not count it as changed", async () => {
    const { attendee, book, notes, size, small } = await seedBooking();
    await book({ answerIds: [small.id] });
    await deleteQuestion(size.id);

    expect(await bookedAnswers(attendee.id)).toMatchObject([
      { questionId: notes.id },
      {
        answer: null,
        answerAtBooking: "Small",
        askedAs: "Size?",
        changed: false,
        question: null,
        questionId: size.id,
      },
    ]);
    expect(await attendeesWithChangedAnswers([attendee.id])).toEqual(new Set());
  });

  it("says a changed answer moves the price when either answer has a price modifier", async () => {
    const { attendee, small } = await seedSmallChangedToLarge();
    expect((await bookedAnswers(attendee.id))[0]?.changesPrice).toBe(false);

    await execute(
      sql`UPDATE answers SET modifier_id = 1 WHERE id = ${small.id}`,
    );
    expect((await bookedAnswers(attendee.id))[0]?.changesPrice).toBe(true);
  });

  it("marks an admin-added answer as changed when the booking recorded none", async () => {
    const { attendee, edit, size, small } = await seedBooking();
    await edit({ answerIds: [small.id] });

    expect(await bookedAnswers(attendee.id)).toEqual([
      {
        answer: "Small",
        answerAtBooking: null,
        askedAs: null,
        changed: true,
        changesPrice: false,
        question: "Size?",
        questionId: size.id,
      },
    ]);
    expect(await attendeesWithChangedAnswers([attendee.id])).toEqual(
      new Set([attendee.id]),
    );
  });

  it("backfills answers_at_booking for pre-snapshot bookings on upgrade without altering existing snapshots", async () => {
    const {
      attendee: legacy,
      edit: editLegacy,
      notes,
      size,
      small,
      large,
    } = await seedBooking();
    await editLegacy({
      answerIds: [small.id],
      textAnswers: [{ questionId: notes.id, text: "Window seat" }],
    });
    expect(await recordRows(legacy.id)).toEqual([]);

    // A second attendee already has its own snapshot, which the backfill must keep intact.
    const {
      attendee: recorded,
      book: bookRecorded,
      edit: editRecorded,
      small: recordedSmall,
      large: recordedLarge,
    } = await seedBooking();
    await bookRecorded({ answerIds: [recordedSmall.id] });
    await editRecorded({ answerIds: [recordedLarge.id] });

    const readBooked = (attendeeId: number) =>
      withTestSession(() => readTestPart(bookedAnswersPart(attendeeId)));

    await runUpgradeFromRelease(
      "Keep the original answers for each booking line.",
      "2026-12-05_backfill_answers_at_booking",
    );
    await reloadSettings(["wrapped_private_key"]);

    expect(await readBooked(legacy.id)).toEqual([
      {
        answer: "Small",
        answerAtBooking: "Small",
        askedAs: "Size?",
        changed: false,
        changesPrice: false,
        question: "Size?",
        questionId: size.id,
      },
      {
        answer: "Window seat",
        answerAtBooking: "Window seat",
        askedAs: "Notes?",
        changed: false,
        changesPrice: false,
        question: "Notes?",
        questionId: notes.id,
      },
    ]);
    expect(await attendeesWithChangedAnswers([legacy.id])).toEqual(new Set());

    // The already-recorded attendee retains its original "Small" snapshot despite now holding "Large".
    const recordedAfter = await readBooked(recorded.id);
    expect(recordedAfter.find((row) => row.answer === "Large")).toMatchObject({
      answer: "Large",
      answerAtBooking: "Small",
      changed: true,
    });

    // Editing legacy after backfill now flags the change against the backfilled snapshot.
    await editLegacy({ answerIds: [large.id] });
    expect(
      (await readBooked(legacy.id)).find((row) => row.questionId === size.id),
    ).toMatchObject({
      answer: "Large",
      answerAtBooking: "Small",
      changed: true,
    });
  });

  it("reads the owner key only when there is free text to show", async () => {
    const { attendee, book, notes, size, small } = await seedBooking();
    await book({ answerIds: [small.id] });

    // Runs outside withTestSession: succeeds only when no key is requested.
    const rows = await readTestPart(bookedAnswersPart(attendee.id));
    expect(rows).toEqual(expectedSizeAndNotes(size.id, notes.id));
  });

  it("deletes the record with the attendee", async () => {
    const { attendee, book, small } = await seedBooking();
    await book({ answerIds: [small.id] });
    await deleteAttendee(attendee.id);

    expect(await recordRows(attendee.id)).toEqual([]);
  });
});
