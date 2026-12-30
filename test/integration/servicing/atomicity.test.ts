import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { getDb, queryOne } from "#db/client.ts";
import { attendeeTextAnswersPart } from "#db/questions/attendee-answers/reads.ts";
import { sql } from "#db/sql.ts";
import { servicingStateRevision } from "#features/servicing/rules.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withDbFault } from "#test-utils/db-fault.ts";
import {
  dropRejectingActivityTrigger,
  installRejectingActivityTrigger,
} from "#test-utils/db-helpers/activity-trigger.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  freeTextQuestionsOn,
  seedQuestion,
} from "#test-utils/db-helpers/question-seeds.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import {
  createServicingHold,
  createTestServicingEvent,
  getServicingEvent,
  servicingRowsForListing,
  updateServicingEvent,
} from "#test-utils/servicing.ts";

const withAnswerInsertFailure = <T>(save: () => Promise<T>) =>
  withDbFault(
    sql`CREATE TRIGGER reject_service_answer BEFORE INSERT ON attendee_answers
      BEGIN SELECT RAISE(ABORT, 'answer insert failed'); END`,
    "reject_service_answer",
    save,
  );

const choiceFor = async (listingId: number) => {
  const {
    answers: [choice],
  } = await seedQuestion({
    answers: ["Vaillant"],
    listingIds: [listingId],
    text: "Boiler model?",
  });
  return { answerId: choice.id };
};

const expectNoServiceEvent = async (listingId: number) => {
  expect(await servicingRowsForListing(listingId)).toEqual([]);
  const counts = await queryOne(sql`SELECT
    (SELECT COUNT(*) FROM attendees WHERE kind = 'servicing') AS events,
    (SELECT COUNT(*) FROM attendee_answers) AS answers,
    (SELECT COUNT(*) FROM activity_log WHERE attendee_id IS NOT NULL) AS entries`);
  expect(counts).toEqual({ answers: 0, entries: 0, events: 0 });
};

describeWithEnv("service event atomic saves", { db: true }, () => {
  for (const fault of ["answer", "activity"]) {
    it(`a failed ${fault} insert rolls back creation without a separate delete`, async () => {
      const listing = await createTestListing({
        maxAttendees: 10,
        name: "Hall",
      });
      const input = {
        bookings: [{ listingId: listing.id, quantity: 2 }],
        name: "Boiler service",
        questionAnswers: [await choiceFor(listing.id)],
      };
      const save = () => createTestServicingEvent(input);
      await withDbFault(
        sql`CREATE TRIGGER reject_service_delete BEFORE DELETE ON attendees
          BEGIN SELECT RAISE(ABORT, 'unexpected delete'); END`,
        "reject_service_delete",
        async () => {
          if (fault === "answer") {
            await expect(withAnswerInsertFailure(save)).rejects.toThrow(
              "answer insert failed",
            );
          } else {
            await installRejectingActivityTrigger();
            try {
              await expect(save()).rejects.toThrow(
                "registration activity rejected",
              );
            } finally {
              await dropRejectingActivityTrigger();
            }
          }
        },
      );
      await expectNoServiceEvent(listing.id);
    });
  }

  it("a failed choice insert leaves the original daily hold, name, date and free text intact", async () => {
    const listing = await createDailyTestListing({
      maxAttendees: 10,
      name: "Daily room",
    });
    const event = await createTestServicingEvent({
      bookings: [{ date: "2099-07-01", listingId: listing.id, quantity: 2 }],
      name: "Original",
    });
    const [notes] = await freeTextQuestionsOn(listing.id, ["Boiler notes?"]);
    const choice = await choiceFor(listing.id);
    await saveAttendeeAnswers(
      new Map([
        [
          event.id,
          {
            answerIds: [],
            textAnswers: [{ questionId: notes.id, text: "Serial 12345" }],
          },
        ],
      ]),
    );
    const before = await servicingRowsForListing(listing.id);
    await expect(
      withAnswerInsertFailure(() =>
        updateServicingEvent(
          event.id,
          {
            bookings: [
              { date: "2099-08-01", listingId: listing.id, quantity: 5 },
            ],
            name: "Changed",
            questionAnswers: [choice],
          },
          servicingStateRevision(event),
        ),
      ),
    ).rejects.toThrow("answer insert failed");
    expect(await getServicingEvent(event.id)).toEqual(event);
    expect(await servicingRowsForListing(listing.id)).toEqual(before);
    const texts = await readTestPart(
      attendeeTextAnswersPart(event.id, await getTestPrivateKey()),
    );
    expect(texts.get(notes.id)).toBe("Serial 12345");
  });

  it("an answer failure cannot undo another operator's committed edit", async () => {
    const { event, id, listing } = await createServicingHold();
    const choice = await choiceFor(listing.id);
    const winner = {
      bookings: [{ listingId: listing.id, quantity: 3 }],
      date: "2099-10-12",
      name: "Replacement",
    };
    const db = getDb();
    const batch = db.batch.bind(db);
    using _overlap = stub(db, "batch", async (statements, mode) => {
      const result = batch(statements, mode);
      if (
        !statements.some(({ sql }) =>
          sql.includes("INSERT INTO attendee_answers"),
        )
      )
        return result;
      // The winner commits after rollback but before the first caller receives the error.
      return result.catch(async (error) => {
        await updateServicingEvent(id, winner);
        throw error;
      });
    });
    await expect(
      withAnswerInsertFailure(() =>
        updateServicingEvent(
          id,
          {
            bookings: [],
            name: "Failed edit",
            questionAnswers: [choice],
          },
          servicingStateRevision(event),
        ),
      ),
    ).rejects.toThrow("answer insert failed");
    expect(await getServicingEvent(id)).toMatchObject(winner);
  });
});
