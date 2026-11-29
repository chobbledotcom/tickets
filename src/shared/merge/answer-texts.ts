/** The free-text answers of two attendees, merged onto the target. They are
 * read before the merge batch deletes the source's rows. */

import type { TextAnswer } from "#db/question-types.ts";
import {
  getAttendeeLineAnswers,
  getAttendeeTextAnswers,
  type LineAnswer,
  textAnswersOf,
} from "#db/questions/attendee-answers/reads.ts";
import {
  type AttendeeLineAnswerWrite,
  lineAnswerWriteKey,
} from "#db/questions/attendee-answers/save.ts";
import { equal, notEqual } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";

/** The line answers of both attendees, one for each question, booking row and
 * ticket. Two answers for one key join into one comma-separated text, the
 * target's first. A text that both give is not repeated. */
export const joinedLineAnswers = (
  target: readonly LineAnswer[],
  source: readonly LineAnswer[],
): AttendeeLineAnswerWrite[] =>
  [...Map.groupBy([...target, ...source], lineAnswerWriteKey).values()].map(
    (same) => {
      const { quantity: _quantity, ...first } = same[0]!;
      return {
        ...first,
        text: [...new Set(same.map(({ text }) => text))].join(", "),
      };
    },
  );

/** Both attendees' free-text answers as the target keeps them. A booking
 * answer keeps the target's text, and a source-only one is adopted. The line
 * answers join by key (see {@link joinedLineAnswers}). */
export const mergedFreeTexts = async (
  targetId: number,
  sourceId: number,
  privateKey: CryptoKey,
): Promise<{
  lineAnswers: AttendeeLineAnswerWrite[];
  textAnswers: TextAnswer[];
}> => {
  const ownerKey = () => Promise.resolve(privateKey);
  const [targetTexts, sourceTexts, targetLines, sourceLines] =
    await Promise.all([
      getAttendeeTextAnswers(targetId, privateKey),
      getAttendeeTextAnswers(sourceId, privateKey),
      getAttendeeLineAnswers(targetId, ownerKey),
      getAttendeeLineAnswers(sourceId, ownerKey),
    ]);
  return {
    lineAnswers: joinedLineAnswers(targetLines, sourceLines),
    textAnswers: textAnswersOf(new Map([...sourceTexts, ...targetTexts])),
  };
};

/** Clear the target's line answers, so the merged set replaces them. */
export const targetLineAnswersDelete = (targetId: number): SqlStatement =>
  deleteFrom(tables.attendee_answers).where((answer) => [
    equal(answer.attendeeId, targetId),
    notEqual(answer.bookingRowId, null),
  ]);
