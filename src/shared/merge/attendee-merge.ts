import { attendeeAccount, revenueAccount } from "#accounting/accounts.ts";
import { writeoffAdjustmentInserts } from "#accounting/adjustments.ts";
import { KIND } from "#accounting/kinds.ts";
import { transfersByEventGroup } from "#accounting/queries.ts";
import { repointAttendeeStatements } from "#accounting/repoint.ts";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  attendeesRemoval,
  checkoutStageDeleteStatements,
  repointAttendeeDependents,
} from "#db/attendees/delete.ts";
import { withTransaction } from "#db/client.ts";
import { assertRowsFreeToMove } from "#db/payment-admit-move.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { getAttendeeAnswersByQuestion } from "#db/questions/attendee-answers/reads.ts";
import {
  prepareAttendeeAnswerSave,
  saveAttendeeAnswersTx,
} from "#db/questions/attendee-answers/save.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { map, mapParallel } from "#fp";
import { CONTACT_INFO_KEYS } from "#shared/contact-info.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { legMatches, sumLegs } from "#shared/ledger/legs.ts";
import {
  mergedFreeTexts,
  targetLineAnswersDelete,
} from "#shared/merge/answer-texts.ts";
import { mergeBookingWrites } from "#shared/merge/attendee-merge-bookings.ts";
import type {
  ApplyAttendeeMergeInput,
  AttendeeMergeApplyResult,
  AttendeeMergeApplySummary,
  AttendeeMergeDiff,
  AttendeeMergeDiffBookingItem,
  BuildAttendeeMergeDiffInput,
} from "#shared/merge/attendee-merge-types.ts";
import {
  applyAnswerDecisions,
  piiFieldsTakenFromSource,
} from "#shared/merge/decisions.ts";
import {
  buildAnswerDiffItems,
  classifyBooking,
  computeVersion,
  contactFieldDiff,
  copiesSourceBooking,
  moneyReversalLegs,
  rowBookingKey,
} from "#shared/merge/diff-rules.ts";
import { nowIso } from "#shared/now.ts";

/**
 * Load the recognised sale amount for one booking from the ledger.
 * Returns 0 for a free or pre-ledger booking.
 */
const bookingSaleAmount = async (
  attendeeId: number,
  listingId: number,
  eventGroup: string,
): Promise<number> => {
  if (!eventGroup) return 0;
  const legs = await transfersByEventGroup(eventGroup);
  return sumLegs(
    legMatches({
      from: attendeeAccount(attendeeId),
      kind: KIND.sale,
      to: revenueAccount(listingId),
    }),
  )(legs);
};

/** Compare source bookings against target bookings and load conflict sale totals. */
const buildBookingDiffItems = (
  targetId: number,
  sourceId: number,
  targetBookings: ListingAttendeeRow[],
  sourceBookings: ListingAttendeeRow[],
): Promise<AttendeeMergeDiffBookingItem[]> => {
  const targetByKey = new Map(
    map((b: ListingAttendeeRow) => [rowBookingKey(b), b] as const)(
      targetBookings,
    ),
  );

  return mapParallel(
    async (sb: ListingAttendeeRow): Promise<AttendeeMergeDiffBookingItem> => {
      const tb = targetByKey.get(rowBookingKey(sb)) ?? null;
      const conflictClass = classifyBooking(sb, tb);
      const sourceSaleAmount =
        conflictClass === "moveable"
          ? 0
          : await bookingSaleAmount(
              sourceId,
              sb.listing_id,
              sb.ledger_event_group,
            );
      const targetSaleAmount =
        tb === null
          ? 0
          : await bookingSaleAmount(
              targetId,
              tb.listing_id,
              tb.ledger_event_group,
            );
      return {
        conflictClass,
        listingId: sb.listing_id,
        packageGroupId: sb.package_group_id,
        parentListingId: sb.parent_listing_id,
        sourceBooking: sb,
        sourceSaleAmount,
        startAt: sb.start_at,
        targetBooking: tb,
        targetSaleAmount,
      };
    },
  )(sourceBookings);
};

/** Build a merge diff between target and source attendees. */
export const buildAttendeeMergeDiff = async (
  input: BuildAttendeeMergeDiffInput,
  questions: QuestionWithAnswers[],
): Promise<AttendeeMergeDiff> => {
  const { targetId, sourceId, targetBookings, sourceBookings } = input;
  const piiFields = CONTACT_INFO_KEYS.map(bindFirst(contactFieldDiff)(input));

  const [targetAnswers, sourceAnswers] = await Promise.all([
    getAttendeeAnswersByQuestion(targetId),
    getAttendeeAnswersByQuestion(sourceId),
  ]);

  const answerItems = buildAnswerDiffItems(
    questions,
    targetAnswers,
    sourceAnswers,
  );
  const bookingItems = await buildBookingDiffItems(
    targetId,
    sourceId,
    targetBookings,
    sourceBookings,
  );
  const version = computeVersion(
    targetId,
    sourceId,
    targetAnswers,
    sourceAnswers,
    targetBookings,
    sourceBookings,
  );

  return { answerItems, bookingItems, piiFields, sourceId, targetId, version };
};

/** Apply a validated merge with explicit decisions. */
export const applyAttendeeMerge = async (
  input: ApplyAttendeeMergeInput,
): Promise<AttendeeMergeApplyResult> => {
  const { targetId, sourceId, diff, decision, privateKey } = input;

  const piiFieldsFromSource = piiFieldsTakenFromSource(diff, decision);
  const { finalAnswers, answersKept, answersTakenFromSource, answersCleared } =
    await applyAnswerDecisions(targetId, diff, decision);

  const {
    rowStatements,
    bookingsMoved,
    bookingsSkipped,
    bookingsReplacedTarget,
    copiedRows,
  } = mergeBookingWrites(sourceId, targetId, diff.bookingItems, (item) =>
    copiesSourceBooking(item, decision),
  );

  // Read free-text answers before the batch deletes the source rows.
  const freeTexts = await mergedFreeTexts(
    targetId,
    sourceId,
    privateKey,
    copiedRows,
  );

  const {
    legs: moneyLegs,
    credited: bookingsCredited,
    writtenOff: bookingsWrittenOff,
  } = moneyReversalLegs(targetId, diff, decision);

  const allStatements = [
    ...rowStatements,
    targetLineAnswersDelete(targetId),
    ...checkoutStageDeleteStatements(sql`${targetId}`),
    // Carry missing payment provenance onto the target before deleting the source.
    update(tables.attendees, { piiPaymentSessionId: null }).where(
      (attendee) => [
        equal(attendee.id, targetId),
        from(tables.attendees)
          .as("sourceAttendee")
          .where({ id: sourceId, piiPaymentSessionId: null })
          .exists(),
      ],
    ),
    // Move source payment references before deleting the source attendee.
    update(tables.processed_payments, { attendeeId: targetId }).where({
      attendeeId: sourceId,
    }),
    ...repointAttendeeDependents(sourceId, targetId),
    ...attendeesRemoval(sql`${sourceId}`),
    ...repointAttendeeStatements(sourceId, targetId),
  ];

  const adjustmentInserts = await writeoffAdjustmentInserts(
    moneyLegs,
    nowIso(),
  );
  const mergedAnswerSet = {
    answerIds: [...finalAnswers.values()],
    ...freeTexts,
  };
  // Re-encrypt answers before opening the transaction to keep the lock short.
  const answerSave = await prepareAttendeeAnswerSave(
    new Map([[targetId, mergedAnswerSet]]),
  );

  await withTransaction(async (tx) => {
    await assertRowsFreeToMove(tx, [targetId, sourceId], "merge");
    await tx.batch([...allStatements, ...adjustmentInserts]);
    await saveAttendeeAnswersTx(tx, answerSave);
    await input.updateTargetPii(tx);
  });

  const summary: AttendeeMergeApplySummary = {
    answersCleared,
    answersKept,
    answersTakenFromSource,
    bookingsCredited,
    bookingsMoved,
    bookingsReplacedTarget,
    bookingsSkipped,
    bookingsWrittenOff,
    piiFieldsFromSource,
  };

  return { success: true, summary };
};
