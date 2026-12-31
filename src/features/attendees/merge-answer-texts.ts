/** The free-text answers of two attendees, merged onto the target. They are
 * read before the merge batch deletes the source's rows. */

import { readPage } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type { TextAnswer } from "#db/question-types.ts";
import {
  attendeeLineAnswersByIdsPart,
  type LineAnswer,
  textAnswersOf,
  textAnswersPart,
} from "#db/questions/attendee-answers/reads.ts";
import type { AttendeeLineAnswerWrite } from "#db/questions/attendee-answers/save.ts";
import { bookingRowSlotKey } from "#db/questions/line-answers.ts";
import { equal, notEqual } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import { requiredMapValue } from "#fp";

/** The line answers of the booking rows that the merge keeps. A copied source
 * row replaces a target row on the same slot, so its answer replaces the
 * target's answer. */
export const keptLineAnswers = (
  target: readonly LineAnswer[],
  source: readonly LineAnswer[],
  copiedRows: ReadonlySet<string>,
): AttendeeLineAnswerWrite[] =>
  [
    ...target.filter((answer) => !copiedRows.has(bookingRowSlotKey(answer))),
    ...source.filter((answer) => copiedRows.has(bookingRowSlotKey(answer))),
  ].map(({ quantity: _quantity, ...answer }) => answer);

/** Both attendees' free-text answers as the target keeps them. A booking
 * answer keeps the target's text, and a source-only one is adopted. A line
 * answer follows its booking row (see {@link keptLineAnswers}). */
export const mergedFreeTexts = async (
  targetId: number,
  sourceId: number,
  privateKey: CryptoKey,
  copiedRows: ReadonlySet<string>,
): Promise<{
  lineAnswers: AttendeeLineAnswerWrite[];
  textAnswers: TextAnswer[];
}> => {
  const ownerKey = () => Promise.resolve(privateKey);
  // The merge replaces the target's answers with this set. A replica can lag
  // behind a recent save, so these reads use the primary.
  const { lineAnswers, textAnswers } = await runWithPrimaryReads(() =>
    readPage({
      lineAnswers: attendeeLineAnswersByIdsPart([targetId, sourceId], ownerKey),
      textAnswers: textAnswersPart([targetId, sourceId], privateKey),
    }),
  );
  const mergedTexts = new Map(
    [sourceId, targetId].flatMap((id) => [...(textAnswers.get(id) ?? [])]),
  );
  return {
    lineAnswers: keptLineAnswers(
      requiredMapValue(lineAnswers, targetId),
      requiredMapValue(lineAnswers, sourceId),
      copiedRows,
    ),
    textAnswers: textAnswersOf(mergedTexts),
  };
};

/** Clear the target's line answers, so the merged set replaces them. */
export const targetLineAnswersDelete = (targetId: number): SqlStatement =>
  deleteFrom(tables.attendee_answers).where((answer) => [
    equal(answer.attendeeId, targetId),
    notEqual(answer.bookingRowId, null),
  ]);
