/** The free-text answers of two attendees, merged onto the target. They are
 * read before the merge batch deletes the source's rows. */

import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type { TextAnswer } from "#db/question-types.ts";
import {
  getAttendeeLineAnswers,
  getAttendeeTextAnswers,
  type LineAnswer,
  textAnswersOf,
} from "#db/questions/attendee-answers/reads.ts";
import type { AttendeeLineAnswerWrite } from "#db/questions/attendee-answers/save.ts";
import { equal, notEqual } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";

/** The key of the booking row that holds a line answer. */
const rowKeyOf = (answer: LineAnswer): string =>
  bookingSlotKey(
    answer.listingId,
    answer.startAt,
    answer.parentListingId,
    answer.bookingPackageGroupId,
  );

/** The line answers of the booking rows that the merge keeps. A copied source
 * row replaces a target row on the same slot, so its answer replaces the
 * target's answer. */
export const keptLineAnswers = (
  target: readonly LineAnswer[],
  source: readonly LineAnswer[],
  copiedRows: ReadonlySet<string>,
): AttendeeLineAnswerWrite[] =>
  [
    ...target.filter((answer) => !copiedRows.has(rowKeyOf(answer))),
    ...source.filter((answer) => copiedRows.has(rowKeyOf(answer))),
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
  const [targetTexts, sourceTexts, targetLines, sourceLines] =
    await runWithPrimaryReads(() =>
      Promise.all([
        getAttendeeTextAnswers(targetId, privateKey),
        getAttendeeTextAnswers(sourceId, privateKey),
        getAttendeeLineAnswers(targetId, ownerKey),
        getAttendeeLineAnswers(sourceId, ownerKey),
      ]),
    );
  return {
    lineAnswers: keptLineAnswers(targetLines, sourceLines, copiedRows),
    textAnswers: textAnswersOf(new Map([...sourceTexts, ...targetTexts])),
  };
};

/** Clear the target's line answers, so the merged set replaces them. */
export const targetLineAnswersDelete = (targetId: number): SqlStatement =>
  deleteFrom(tables.attendee_answers).where((answer) => [
    equal(answer.attendeeId, targetId),
    notEqual(answer.bookingRowId, null),
  ]);
