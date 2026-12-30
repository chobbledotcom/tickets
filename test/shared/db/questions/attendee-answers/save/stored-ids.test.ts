import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeTextAnswersPart } from "#db/questions/attendee-answers/reads.ts";
import { sql } from "#db/sql.ts";
import {
  createAttendee,
  seedChoiceAndTextQuestions,
} from "#test/shared/db/questions/helpers.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { expectQueryRows } from "#test-utils/query-rows.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

describeWithEnv("db > attendee answers > mixed answers", { db: true }, () => {
  it("replaces choices and typed text for several attendees in one database call", async () => {
    const {
      large: lastChoice,
      listing,
      notes: textQuestion,
      size: choiceQuestion,
      small: firstChoice,
    } = await seedChoiceAndTextQuestions();
    const firstAttendee = await createAttendee(listing.id, "Alice");
    const secondAttendee = await createAttendee(listing.id, "Bob");
    const oldAnswers = {
      answerIds: [firstChoice.id],
      textAnswers: [{ questionId: textQuestion.id, text: "Old" }],
    };

    // Each attendee lists the same choices and text in a different order.
    // The last answer for each question wins.
    const selections = [
      {
        answerIds: [firstChoice.id, lastChoice.id],
        attendee: firstAttendee,
        savedChoice: lastChoice.id,
        texts: ["First", "Last"],
      },
      {
        answerIds: [lastChoice.id, firstChoice.id],
        attendee: secondAttendee,
        savedChoice: firstChoice.id,
        texts: ["Last", "First"],
      },
    ];
    await saveAttendeeAnswers(
      new Map(selections.map(({ attendee }) => [attendee.id, oldAnswers])),
    );

    const calls = await countDatabaseCalls(1, () =>
      saveAttendeeAnswers(
        new Map(
          selections.map(({ answerIds, attendee, texts }) => [
            attendee.id,
            {
              answerIds,
              textAnswers: texts.map((text) => ({
                questionId: textQuestion.id,
                text,
              })),
            },
          ]),
        ),
      ),
    );
    expect(calls).toBe(1);
    await expectQueryRows(
      sql`SELECT attendee_id, question_id, answer_id, string_id
         FROM attendee_answers ORDER BY attendee_id, question_id`,
      selections.flatMap(({ attendee, savedChoice }) => [
        {
          answer_id: savedChoice,
          attendee_id: attendee.id,
          question_id: choiceQuestion.id,
          string_id: null,
        },
        {
          answer_id: null,
          attendee_id: attendee.id,
          question_id: textQuestion.id,
          string_id: expect.any(Number),
        },
      ]),
    );
    const key = await getTestPrivateKey();
    for (const { attendee, texts } of selections) {
      expect(
        await readTestPart(attendeeTextAnswersPart(attendee.id, key)),
      ).toEqual(new Map([[textQuestion.id, texts.at(-1)]]));
    }
    await expectQueryRows(
      sql`SELECT id, times_selected FROM answers WHERE id IN (${firstChoice.id}, ${lastChoice.id}) ORDER BY id`,
      [
        { id: firstChoice.id, times_selected: 1 },
        { id: lastChoice.id, times_selected: 1 },
      ],
    );
    await expectQueryRows(
      sql`SELECT used_count FROM strings ORDER BY used_count`,
      [{ used_count: 0 }, { used_count: 1 }, { used_count: 1 }],
    );
  });
});
