import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { logActivity } from "#db/activity-log.ts";
import { execute } from "#db/client.ts";
import { bookedAnswersTail } from "#db/questions/attendee-answers/at-booking.ts";
import { prepareAttendeeAnswerSave } from "#db/questions/attendee-answers/save.ts";
import { deleteQuestion } from "#db/questions/delete.ts";
import {
  emptySelectedQuestionAnswers,
  questionsForAttendeePart,
} from "#features/attendees/questions.ts";
import { tableRows } from "#test/blackbox/record-pages.ts";
import { assignQuestion } from "#test/shared/db/questions/helpers.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { adminGet, withTestSession } from "#test-utils/session.ts";

describeWithEnv("attendee page activity and questions", { db: true }, () => {
  it("the overview returns three recent activities while the full tab returns all", async () => {
    const listing = await createTestListing({ name: "Activity listing" });
    const attendee = await bookTestAttendee([listing.id], "Activity attendee");
    for (const message of [
      "First activity",
      "Second activity",
      "Third activity",
      "Fourth activity",
    ]) {
      await logActivity(message, listing, attendee.id);
    }

    const overviewHtml = await (
      await adminGet(`/admin/attendees/${attendee.id}`)
    ).text();
    const full = await (
      await adminGet(`/admin/attendees/${attendee.id}/activity`)
    ).text();

    expectIncludesAll(overviewHtml, [
      "Fourth activity",
      "Third activity",
      "Second activity",
    ]);
    assert(!overviewHtml.includes("First activity"));
    expect(tableRows(full).map(([, message]) => message)).toEqual([
      "Fourth activity",
      "Third activity",
      "Second activity",
      "First activity",
    ]);
  });

  it("loads the questions and selected choices for existing booking lines", async () => {
    const listing = await createTestListing({ name: "Question listing" });
    const attendee = await bookTestAttendee([listing.id], "Question attendee");
    const { answer, question } = await assignQuestion(
      listing.id,
      "Which size?",
      "Small",
    );
    await saveAttendeeAnswers(new Map([[attendee.id, [answer.id]]]));

    const selected = await withTestSession(async () =>
      readTestPart(
        questionsForAttendeePart(attendee.id, await getTestPrivateKey()),
      ),
    );

    expect(selected.questions.map((item) => item.text)).toEqual([
      question.text,
    ]);
    expect(selected.selectedAnswerIds).toEqual([answer.id]);
    expect(selected.selectedTextAnswers).toEqual(new Map());
  });

  it("loads the answers at booking after the listing stops asking the question", async () => {
    const listing = await createTestListing({ name: "Record listing" });
    const attendee = await bookTestAttendee([listing.id], "Record attendee");
    const { answer, question } = await assignQuestion(
      listing.id,
      "Which size?",
      "Small",
    );
    // Record the answers at booking the way the create batch does.
    const tail = bookedAnswersTail(
      await prepareAttendeeAnswerSave(
        new Map([[0, { answerIds: [answer.id] }]]),
      ),
      [listing.id],
    );
    for (const statement of tail(attendee.ticket_token_index)) {
      await execute(statement);
    }
    await deleteQuestion(question.id);

    const selected = await withTestSession(async () =>
      readTestPart(
        questionsForAttendeePart(attendee.id, await getTestPrivateKey()),
      ),
    );

    expect(selected.questions).toEqual([]);
    expect(selected.atBooking).toEqual([
      {
        answer: null,
        answerAtBooking: "Small",
        askedAs: "Which size?",
        changed: false,
        changesPrice: false,
        question: null,
        questionId: question.id,
      },
    ]);
  });

  it("returns independent empty question selections when no question applies", async () => {
    const first = emptySelectedQuestionAnswers();
    const second = emptySelectedQuestionAnswers();

    first.selectedAnswerIds.push(1);
    first.selectedTextAnswers.set(2, "changed");

    expect(second.selectedAnswerIds).toEqual([]);
    expect(second.selectedTextAnswers).toEqual(new Map());
    expect(second.assigned.questionListingMap).not.toBe(
      first.assigned.questionListingMap,
    );
    expect(second.questions).toEqual([]);
    expect(second.atBooking).toEqual([]);
  });
});
