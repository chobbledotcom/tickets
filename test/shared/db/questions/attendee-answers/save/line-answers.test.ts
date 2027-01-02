import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeesApi } from "#db/attendees/api.ts";
import { execute, queryAll } from "#db/client.ts";
import {
  bookedAnswersPart,
  bookedAnswersTail,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  type AttendeeAnswerSet,
  groupListingAnswerSets,
  prepareAttendeeAnswerSave,
  withLineAnswers,
} from "#db/questions/attendee-answers/save.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import {
  createAttendee,
  createQuestion,
} from "#test/shared/db/questions/helpers.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { bookTestAttendee } from "#test-utils/db-helpers/attendees.ts";
import { readStoredLineAnswers } from "#test-utils/db-helpers/line-answers.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { seedListingLevelQuestion } from "#test-utils/db-helpers/question-seeds.ts";
import { testLineAnswer } from "#test-utils/factories-questions.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withTestSession } from "#test-utils/session.ts";
import type { Attendee } from "#types";

const storedRows = (attendeeId: number) =>
  queryAll<{
    booking_row_id: number | null;
    listing_id: number | null;
    question_id: number;
    string_id: number;
  }>(
    sql`SELECT given.booking_row_id, line.listing_id,
            given.question_id, given.string_id
       FROM attendee_answers AS given
       LEFT JOIN listing_attendees AS line ON line.id = given.booking_row_id
      WHERE given.attendee_id = ${attendeeId}
      ORDER BY line.listing_id, given.question_id`,
  );

const usedCounts = async (): Promise<number[]> =>
  (
    await queryAll<{ used_count: number }>(
      sql`SELECT used_count FROM strings ORDER BY id`,
    )
  ).map((row) => row.used_count);

/** Save the given answers for one attendee. */
const saveFor = (
  attendeeId: number,
  answers: Omit<AttendeeAnswerSet, "answerIds">,
) =>
  saveAttendeeAnswers(new Map([[attendeeId, { answerIds: [], ...answers }]]));

const listingLevelQuestion = async () =>
  (await seedListingLevelQuestion()).question;

type SavedAnswers = Omit<AttendeeAnswerSet, "answerIds">;

/** Two discos booked by one attendee, with the answers `answers` names saved,
 * and what the database then holds. */
const savedOnTwoDiscos = async (
  answers: (ids: { a: number; b: number; q: number }) => SavedAnswers,
) => {
  const discoA = await createTestListing({ name: "Disco A" });
  const discoB = await createTestListing({ name: "Disco B" });
  const attendee = await bookTestAttendee([discoA.id, discoB.id], "Parent");
  const pupil = await listingLevelQuestion();
  const ids = { a: discoA.id, b: discoB.id, q: pupil.id };
  await saveFor(attendee.id, answers(ids));
  return {
    ...ids,
    attendeeId: attendee.id,
    read: () => readStoredLineAnswers(attendee.id),
    rows: await storedRows(attendee.id),
  };
};

/** One answer on each disco: `first` on disco A, `second` on disco B. */
const onBoth =
  (first: string, second: string) =>
  ({ a, b, q }: { a: number; b: number; q: number }): SavedAnswers => ({
    lineAnswers: [testLineAnswer(a, q, first), testLineAnswer(b, q, second)],
  });

/** The child booked under a parent, and again through a package. */
const bookWithTwoPaths = async (
  parentId: number,
  childId: number,
): Promise<Attendee> => {
  const result = await attendeesApi.createAttendeeAtomic({
    bookings: [
      { listingId: parentId },
      { listingId: childId, parentListingId: parentId },
      { listingId: childId, packageGroupId: 9 },
    ],
    email: "parent@test.com",
    name: "Parent",
  });
  if (!result.success) throw new Error(`Failed: ${result.reason}`);
  return result.attendees[0]!;
};

describeWithEnv("db > attendee answers > line answers", { db: true }, () => {
  it("files each line's answer against that line's booking row", async () => {
    const saved = await savedOnTwoDiscos(onBoth("Ava", "Ben"));
    expect(saved.rows.map((row) => row.listing_id)).toEqual([saved.a, saved.b]);
    expect(await saved.read()).toEqual([
      testLineAnswer(saved.a, saved.q, "Ava"),
      testLineAnswer(saved.b, saved.q, "Ben"),
    ]);
  });

  it("keeps both lines' answers when two children share a name", async () => {
    const saved = await savedOnTwoDiscos(onBoth("Sam", "Sam"));
    expect(new Set(saved.rows.map((row) => row.string_id)).size).toBe(1);
    expect(saved.rows).toHaveLength(2);
    expect(await usedCounts()).toEqual([2]);
  });

  it("keeps the last answer when one ticket repeats a question", async () => {
    const saved = await savedOnTwoDiscos(({ a, q }) => ({
      lineAnswers: [
        testLineAnswer(a, q, "First"),
        testLineAnswer(a, q, "Last"),
      ],
    }));
    expect(await saved.read()).toEqual([
      testLineAnswer(saved.a, saved.q, "Last"),
    ]);
  });

  it("files one answer for each ticket of a line", async () => {
    const disco = await createTestListing({ name: "Disco A" });
    const attendee = await bookTestAttendee(
      [{ listingId: disco.id, quantity: 2 }],
      "Parent",
    );
    const pupil = await listingLevelQuestion();
    await saveFor(attendee.id, {
      lineAnswers: [0, 1].map((unit) =>
        testLineAnswer(disco.id, pupil.id, `Pupil ${unit + 1}`, { unit }),
      ),
    });
    expect(await readStoredLineAnswers(attendee.id)).toEqual([
      testLineAnswer(disco.id, pupil.id, "Pupil 1", { unit: 0 }),
      testLineAnswer(disco.id, pupil.id, "Pupil 2", { unit: 1 }),
    ]);
  });

  it("files nothing for a listing the attendee did not book", async () => {
    const other = await createTestListing({ name: "Disco C" });
    const saved = await savedOnTwoDiscos(({ q }) => ({
      lineAnswers: [testLineAnswer(other.id, q, "Cy")],
    }));
    expect(saved.rows).toEqual([]);
  });

  it("files nothing for a question that no longer exists", async () => {
    const saved = await savedOnTwoDiscos(({ a }) => ({
      lineAnswers: [testLineAnswer(a, 999_999, "Ava")],
    }));
    expect(saved.rows).toEqual([]);
  });

  it("a booking-level save leaves the line answers alone", async () => {
    const note = await createQuestion("Note", { displayType: "free_text" });
    const saved = await savedOnTwoDiscos(({ a, q }) => ({
      lineAnswers: [testLineAnswer(a, q, "Ava")],
      textAnswers: [{ questionId: note.id, text: "First note" }],
    }));
    await saveFor(saved.attendeeId, {
      textAnswers: [{ questionId: note.id, text: "New" }],
    });
    const rows = await storedRows(saved.attendeeId);
    expect(rows.map((row) => [row.question_id, row.listing_id])).toEqual([
      [note.id, null],
      [saved.q, saved.a],
    ]);
  });

  it("takes the answers with the booking row", async () => {
    const saved = await savedOnTwoDiscos(onBoth("Ava", "Ben"));
    await execute(
      deleteFrom(tables.listing_attendees).where({
        attendeeId: saved.attendeeId,
        listingId: saved.a,
      }),
    );
    expect(await saved.read()).toEqual([
      testLineAnswer(saved.b, saved.q, "Ben"),
    ]);
    expect(await usedCounts()).toEqual([0, 1]);
  });

  it("files each answer on the one row of its slot, when a listing is booked under a parent and in a package", async () => {
    const parent = await createTestListing({ name: "Parent" });
    const child = await createTestListing({ name: "Child" });
    const attendee = await bookWithTwoPaths(parent.id, child.id);
    const pupil = await listingLevelQuestion();
    const underParent = { parentListingId: parent.id };
    const inPackage = { packageGroupId: 9 };
    await saveFor(attendee.id, {
      lineAnswers: [
        testLineAnswer(child.id, pupil.id, "Kit", underParent),
        testLineAnswer(child.id, pupil.id, "Kim", inPackage),
      ],
    });
    expect(await readStoredLineAnswers(attendee.id)).toEqual([
      testLineAnswer(child.id, pupil.id, "Kit", underParent),
      testLineAnswer(child.id, pupil.id, "Kim", inPackage),
    ]);
  });

  it("the create batch copies the original line ciphertext but keeps booking-level comparisons separate", async () => {
    const disco = await createTestListing({ name: "Disco A" });
    const { question: pupil } = await seedListingLevelQuestion([disco.id]);
    const note = await createQuestion("Note", {
      assignAll: true,
      displayType: "free_text",
    });
    const attendee = await createAttendee(disco.id);
    const prepared = await prepareAttendeeAnswerSave(
      withLineAnswers(
        groupListingAnswerSets(
          [{ attendee: { id: 0 }, listing: { id: disco.id } }],
          {},
          {
            [String(disco.id)]: [{ questionId: note.id, text: "Nut allergy" }],
          },
        ),
        0,
        [testLineAnswer(disco.id, pupil.id, "Ava")],
      ),
    );
    for (const statement of bookedAnswersTail(prepared, [disco.id])(
      attendee.ticket_token_index,
    )) {
      await execute(statement);
    }
    expect(await readStoredLineAnswers(attendee.id)).toEqual([
      testLineAnswer(disco.id, pupil.id, "Ava"),
    ]);
    const [original] = await queryAll<{
      free_text: string;
      free_text_index: string;
      encrypted_text: string;
      text_index: string;
    }>(sql`SELECT booked.free_text, booked.free_text_index,
        string.encrypted_text, string.text_index
      FROM answers_at_booking AS booked
      INNER JOIN attendee_answers AS given
        ON given.attendee_id = booked.attendee_id AND given.question_id = booked.question_id
        AND given.booking_row_id = booked.booking_row_id AND given.unit_index = booked.unit_index
      INNER JOIN strings AS string ON string.id = given.string_id
      WHERE booked.attendee_id = ${attendee.id} AND booked.question_id = ${pupil.id}`);
    expect(original?.free_text).toMatch(/^hyb:1:/);
    expect(original?.free_text).toBe(original?.encrypted_text);
    expect(original?.free_text_index).toBe(original?.text_index);
    expect(
      (
        await withTestSession(() =>
          readTestPart(bookedAnswersPart(attendee.id)),
        )
      ).map(({ questionId }) => questionId),
    ).toEqual([note.id]);
  });
});
