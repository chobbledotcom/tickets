import { ATTENDEE, REVENUE } from "#accounting/accounts.ts";
import { writeoffAdjustmentInserts } from "#accounting/adjustments.ts";
import { KIND } from "#accounting/kinds.ts";
import { ofKind, sideAmong } from "#accounting/projection-sql.ts";
import { orderLegs } from "#accounting/queries.ts";
import { repointAttendeeStatements } from "#accounting/repoint.ts";
import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  attendeesRemoval,
  checkoutStageDeleteStatements,
  repointAttendeeDependents,
} from "#db/attendees/delete.ts";
import { withTransaction } from "#db/client.ts";
import {
  primaryPageRows,
  projectPageRows,
  projectPart,
  readPage,
} from "#db/fill-together.ts";
import { assertRowsFreeToMove } from "#db/payment-admit-move.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import {
  prepareAttendeeAnswerSave,
  saveAttendeeAnswersTx,
} from "#db/questions/attendee-answers/save.ts";
import { equal, literal, sum } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { mapParallel, unique } from "#fp";
import { CONTACT_INFO_KEYS } from "#shared/contact/info.ts";
import { bindFirst } from "#shared/fp/bind.ts";
import { nowIso } from "#shared/now.ts";
import {
  mergedFreeTexts,
  targetLineAnswersDelete,
} from "./merge-answer-texts.ts";
import { mergeBookingWrites } from "./merge-bookings.ts";
import { applyAnswerDecisions } from "./merge-decisions.ts";
import {
  buildAnswerDiffItems,
  classifyBooking,
  computeVersion,
  contactFieldDiff,
  copiesSourceBooking,
  type MergeChoiceRow,
  moneyReversalLegs,
  rowBookingKey,
} from "./merge-diff-rules.ts";
import type {
  ApplyAttendeeMergeInput,
  AttendeeMergeApplyResult,
  AttendeeMergeApplySummary,
  AttendeeMergeDiff,
  AttendeeMergeDiffBookingItem,
  BuildAttendeeMergeDiffInput,
} from "./merge-types.ts";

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

type StoredChoice = Omit<MergeChoiceRow, "answerText" | "questionText"> & {
  answerText: EnvKeyEncrypted;
  questionText: EnvKeyEncrypted | null;
};

const openChoices = mapParallel(
  async (row: StoredChoice): Promise<MergeChoiceRow> => ({
    ...row,
    answerText: await decrypt(row.answerText),
    questionText:
      row.questionText === null ? null : await decrypt(row.questionText),
  }),
);

const mergeChoicesPart = (targetId: number, sourceId: number) => {
  const ids = sql`(${targetId}, ${sourceId})`;
  return projectPart(
    primaryPageRows(
      typedSql<RowsStatement<StoredChoice>>(sql`
        SELECT given.attendee_id AS attendeeId, answer.question_id AS questionId,
               question.text AS questionText, answer.id AS answerId, answer.text AS answerText
          FROM attendee_answers AS given
          JOIN answers AS answer ON answer.id = given.answer_id
          LEFT JOIN questions AS question ON question.id = answer.question_id
            AND (question.assign_all = 1 OR EXISTS (
              SELECT 1 FROM listing_questions AS assignment
              JOIN listing_attendees AS line ON line.listing_id = assignment.listing_id
              WHERE assignment.question_id = question.id AND line.attendee_id IN ${ids}))
         WHERE given.attendee_id IN ${ids}
         ORDER BY answer.question_id, given.attendee_id, answer.id`),
    ),
    openChoices,
  );
};

/** The reads and answers behind one merge diff. */
export const mergeDiffParts = (input: BuildAttendeeMergeDiffInput) => ({
  bookingItems: bookingDiffPart(input),
  choices: mergeChoicesPart(input.targetId, input.sourceId),
});

/** Build the diff from parts that a caller loaded with its own page batch. */
export const mergeDiffFromParts = (
  input: BuildAttendeeMergeDiffInput,
  {
    bookingItems,
    choices,
  }: {
    bookingItems: AttendeeMergeDiffBookingItem[];
    choices: MergeChoiceRow[];
  },
): AttendeeMergeDiff => {
  const piiFields = CONTACT_INFO_KEYS.map(bindFirst(contactFieldDiff)(input));
  const answerItems = buildAnswerDiffItems(choices, input.targetId);
  const version = computeVersion(
    input.targetId,
    input.sourceId,
    answerItems,
    input.targetBookings,
    input.sourceBookings,
  );
  return { answerItems, bookingItems, piiFields, version };
};

/** Build a merge diff between target and source attendees. */
export const buildAttendeeMergeDiff = async (
  input: BuildAttendeeMergeDiffInput,
): Promise<AttendeeMergeDiff> => {
  const values = await runWithPrimaryReads(() =>
    readPage(mergeDiffParts(input)),
  );
  return mergeDiffFromParts(input, values);
};

/** Apply a validated merge with explicit decisions. */
export const applyAttendeeMerge = async (
  input: ApplyAttendeeMergeInput,
): Promise<AttendeeMergeApplyResult> => {
  const { targetId, sourceId, diff, decision, privateKey } = input;

  const { answerIds, answersTakenFromSource, answersCleared } =
    applyAnswerDecisions(diff, decision);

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
    answerIds,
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
