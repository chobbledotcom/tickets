import { ATTENDEE, REVENUE } from "#accounting/accounts.ts";
import { writeoffAdjustmentInserts } from "#accounting/adjustments.ts";
import { KIND } from "#accounting/kinds.ts";
import { ofKind, sideAmong } from "#accounting/projection-sql.ts";
import { orderLegs } from "#accounting/queries.ts";
import { repointAttendeeStatements } from "#accounting/repoint.ts";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  attendeesRemoval,
  checkoutStageDeleteStatements,
  repointAttendeeDependents,
} from "#db/attendees/delete.ts";
import { withTransaction } from "#db/client.ts";
import { type PagePart, projectPageRows, readPage } from "#db/fill-together.ts";
import { assertRowsFreeToMove } from "#db/payment-admit-move.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { attendeeAnswersByQuestionPart } from "#db/questions/attendee-answers/reads.ts";
import {
  prepareAttendeeAnswerSave,
  saveAttendeeAnswersTx,
} from "#db/questions/attendee-answers/save.ts";
import { equal, literal, sum } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { unique } from "#fp";
import { CONTACT_INFO_KEYS } from "#shared/contact-info.ts";
import { bindFirst } from "#shared/fp-bind.ts";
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
import { applyAnswerDecisions } from "#shared/merge/decisions.ts";
import {
  type AnswerMap,
  buildAnswerDiffItems,
  classifyBooking,
  computeVersion,
  contactFieldDiff,
  copiesSourceBooking,
  moneyReversalLegs,
  rowBookingKey,
} from "#shared/merge/diff-rules.ts";
import { nowIso } from "#shared/now.ts";

const bookingPairs = ({
  sourceBookings,
  targetBookings,
}: BuildAttendeeMergeDiffInput) => {
  const targets = new Map(
    targetBookings.map((row) => [rowBookingKey(row), row]),
  );
  return sourceBookings.map((source) => ({
    source,
    target: targets.get(rowBookingKey(source)) ?? null,
  }));
};

const saleKey = (customer: string, listing: string, eventGroup: string) =>
  JSON.stringify([customer, listing, eventGroup]);

/** A move keeps its own sale. Only a conflict can discard one. */
const bookingDiffPart = (input: BuildAttendeeMergeDiffInput) => {
  const pairs = bookingPairs(input);
  const customers = [String(input.sourceId), String(input.targetId)];
  const conflicts = pairs.flatMap(({ source, target }) =>
    target ? [source, target] : [],
  );
  const groups = unique(
    conflicts.map((row) => row.ledger_event_group).filter(Boolean),
  );
  const listings = unique(conflicts.map((row) => String(row.listing_id)));
  const sales = orderLegs(groups)
    .where((leg) => [
      ofKind(KIND.sale)(leg),
      sideAmong("source", literal(ATTENDEE), customers)(leg),
      sideAmong("dest", literal(REVENUE), listings)(leg),
    ])
    .groupBy((leg) => [leg.sourceId, leg.destId, leg.eventGroup])
    .select((leg) => ({
      amount: sum(leg.amount),
      customer: leg.sourceId,
      eventGroup: leg.eventGroup,
      listing: leg.destId,
    }));
  return projectPageRows(groups.length ? sales : null, (rows) => {
    const totals = new Map(
      rows.map(({ customer, listing, eventGroup, amount }) => [
        saleKey(customer, listing, eventGroup),
        Number(amount),
      ]),
    );
    return bookingDiff(input, pairs, totals);
  });
};

const bookingDiff = (
  input: BuildAttendeeMergeDiffInput,
  pairs: ReturnType<typeof bookingPairs>,
  totals: ReadonlyMap<string, number>,
): AttendeeMergeDiffBookingItem[] => {
  const amountFor = (customer: number, row: ListingAttendeeRow) => {
    const key = saleKey(
      String(customer),
      String(row.listing_id),
      row.ledger_event_group,
    );
    return totals.get(key) ?? 0;
  };
  return pairs.map(({ source, target }) => ({
    conflictClass: classifyBooking(source, target),
    listingId: source.listing_id,
    packageGroupId: source.package_group_id,
    parentListingId: source.parent_listing_id,
    sourceBooking: source,
    sourceSaleAmount: target ? amountFor(input.sourceId, source) : 0,
    startAt: source.start_at,
    targetBooking: target,
    targetSaleAmount: target ? amountFor(input.targetId, target) : 0,
  }));
};

/** The reads and answers behind one merge diff. */
export const mergeDiffParts = (
  input: BuildAttendeeMergeDiffInput,
  assigned: PagePart<QuestionWithAnswers[]>,
) => ({
  bookingItems: bookingDiffPart(input),
  questions: assigned,
  sourceAnswers: attendeeAnswersByQuestionPart(input.sourceId),
  targetAnswers: attendeeAnswersByQuestionPart(input.targetId),
});

/** Build the diff from parts that a caller loaded with its own page batch. */
export const mergeDiffFromParts = (
  input: BuildAttendeeMergeDiffInput,
  {
    bookingItems,
    questions,
    sourceAnswers,
    targetAnswers,
  }: {
    bookingItems: AttendeeMergeDiffBookingItem[];
    questions: QuestionWithAnswers[];
    sourceAnswers: AnswerMap;
    targetAnswers: AnswerMap;
  },
): AttendeeMergeDiff => {
  const piiFields = CONTACT_INFO_KEYS.map(bindFirst(contactFieldDiff)(input));
  const answerItems = buildAnswerDiffItems(
    questions,
    targetAnswers,
    sourceAnswers,
  );
  const version = computeVersion(
    input.targetId,
    input.sourceId,
    targetAnswers,
    sourceAnswers,
    input.targetBookings,
    input.sourceBookings,
  );
  return { answerItems, bookingItems, piiFields, version };
};

/** Build a merge diff between target and source attendees. */
export const buildAttendeeMergeDiff = async (
  input: BuildAttendeeMergeDiffInput,
  assigned: PagePart<QuestionWithAnswers[]>,
): Promise<AttendeeMergeDiff> => {
  const values = await runWithPrimaryReads(() =>
    readPage(mergeDiffParts(input, assigned)),
  );
  return mergeDiffFromParts(input, values);
};

/** Apply a validated merge with explicit decisions. */
export const applyAttendeeMerge = async (
  input: ApplyAttendeeMergeInput,
): Promise<AttendeeMergeApplyResult> => {
  const { targetId, sourceId, diff, decision, privateKey } = input;

  const { finalAnswers, answersTakenFromSource, answersCleared } =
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
    // Source removal deletes any tax assessments that still name the source.
    ...repointAttendeeStatements(sourceId, targetId),
    ...attendeesRemoval(sql`${sourceId}`),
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
    answersTakenFromSource,
    bookingsCredited,
    bookingsMoved,
    bookingsReplacedTarget,
    bookingsSkipped,
    bookingsWrittenOff,
  };

  return { summary };
};
