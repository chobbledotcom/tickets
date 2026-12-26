import { writeoffAdjustmentInserts } from "#accounting/adjustments.ts";
import { amountOf, measureOf, saleLeg } from "#accounting/projection-sql.ts";
import { repointAttendeeStatements } from "#accounting/repoint.ts";
import { decrypt } from "#crypto/encryption.ts";
import { hmacHashSync } from "#crypto/hashing.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  attendeesRemoval,
  checkoutStageDeleteStatements,
  repointAttendeeDependents,
} from "#db/attendees/delete.ts";
import { listingAttendeeRowColumnsFrom } from "#db/attendees/queries.ts";
import { BOOKING_ROW } from "#db/attendees/select.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import {
  combinePageParts,
  type PagePart,
  primaryPageRows,
  readPart,
} from "#db/fill-together.ts";
import { assertRowsFreeToMove } from "#db/payment-admit-move.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import {
  prepareAttendeeAnswerSave,
  saveAttendeeAnswersTx,
} from "#db/questions/attendee-answers/save.ts";
import { readBatchOn } from "#db/read.ts";
import { equal } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { byId, mapParallel, partition, requiredMapValue } from "#fp";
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
  ReviewedCustomer,
} from "#shared/merge/attendee-merge-types.ts";
import { applyAnswerDecisions } from "#shared/merge/decisions.ts";
import {
  buildAnswerDiffItems,
  classifyBooking,
  contactFieldDiff,
  copiesSourceBooking,
  type MergeChoiceRow,
  moneyReversalLegs,
  rowBookingKey,
} from "#shared/merge/diff-rules.ts";
import { nowIso } from "#shared/now.ts";

type ReviewedBooking = ListingAttendeeRow & {
  attendee_id: number;
  saleAmount: number;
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

const grossSale = measureOf(
  amountOf(
    saleLeg(
      BOOKING_ROW.attendeeId,
      BOOKING_ROW.listingId,
      BOOKING_ROW.ledgerEventGroup,
    ),
  ),
);

/** One batch for both sides. The write repeats these reads on its own transaction.
 * Interned string ids cover free text without a second decryption. */
const reviewReads = (targetId: number, sourceId: number) => {
  const ids = sql`(${targetId}, ${sourceId})`;
  return [
    typedSql<RowsStatement<ReviewedBooking>>(sql`
      SELECT listingAttendee.id, listingAttendee.attendee_id,
             ${listingAttendeeRowColumnsFrom("listingAttendee")},
             CASE WHEN listingAttendee.ledger_event_group = '' THEN 0 ELSE ${grossSale} END AS saleAmount
        FROM listing_attendees AS listingAttendee
       WHERE listingAttendee.attendee_id IN ${ids}
       ORDER BY listingAttendee.start_at, listingAttendee.listing_id, listingAttendee.id`),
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
    typedSql<RowsStatement<unknown>>(sql`
      SELECT attendee_id, question_id, booking_row_id, unit_index, string_id
        FROM attendee_answers
       WHERE attendee_id IN ${ids} AND string_id IS NOT NULL
       ORDER BY attendee_id, question_id, booking_row_id, unit_index`),
  ] as const;
};

/** The badges matter too: the merge deletes the source's pending sends. */
const customerFacts = (customer: ReviewedCustomer) => [
  customer.id,
  customer.pii_blob,
  customer.status_id,
  customer.email_pending,
  customer.webhooks_pending,
];

/** Only the mark goes into the hidden field, never the actual records. */
const reviewVersion = (
  target: ReviewedCustomer,
  source: ReviewedCustomer,
  rows: readonly [ReviewedBooking[], StoredChoice[], unknown[]],
) =>
  hmacHashSync(
    JSON.stringify([
      "merge",
      customerFacts(target),
      customerFacts(source),
      rows,
    ]),
  );

/** Either customer can disappear between the preview and the write. */
const currentReviewOrNull = async (
  tx: TxScope,
  targetId: number,
  sourceId: number,
) => {
  const [contacts, ...rows] = await readBatchOn(tx, [
    typedSql<RowsStatement<ReviewedCustomer>>(sql`
      SELECT id, pii_blob, status_id, email_pending, webhooks_pending
        FROM attendees WHERE id IN (${targetId}, ${sourceId})`),
    ...reviewReads(targetId, sourceId),
  ]);
  if (contacts.length !== 2) return null;
  const customers = byId(contacts);
  return reviewVersion(
    requiredMapValue(customers, targetId),
    requiredMapValue(customers, sourceId),
    rows,
  );
};

const buildBookingDiffItems = (
  rows: ReviewedBooking[],
  targetId: number,
): AttendeeMergeDiffBookingItem[] => {
  const [target, source] = partition(
    (row: ReviewedBooking) => row.attendee_id === targetId,
  )(rows);
  const targetByKey = new Map(target.map((row) => [rowBookingKey(row), row]));
  return source.map((sb) => {
    const tb = targetByKey.get(rowBookingKey(sb)) ?? null;
    return {
      conflictClass: classifyBooking(sb, tb),
      listingId: sb.listing_id,
      packageGroupId: sb.package_group_id,
      parentListingId: sb.parent_listing_id,
      sourceBooking: sb,
      sourceSaleAmount: tb ? sb.saleAmount : 0,
      startAt: sb.start_at,
      targetBooking: tb,
      targetSaleAmount: tb?.saleAmount ?? 0,
    };
  });
};

/** The batched reads and preview builder for one customer merge. */
export const mergeDiffPart = (
  input: BuildAttendeeMergeDiffInput,
): PagePart<AttendeeMergeDiff> => {
  const { targetPii, sourcePii } = input;
  const [bookingsSql, choicesSql, freeTextSql] = reviewReads(
    targetPii.id,
    sourcePii.id,
  );
  return combinePageParts(
    {
      bookings: primaryPageRows(bookingsSql),
      choices: primaryPageRows(choicesSql),
      freeTexts: primaryPageRows(freeTextSql),
    },
    async ({ bookings, choices, freeTexts }) => ({
      answerItems: buildAnswerDiffItems(
        await openChoices(choices),
        targetPii.id,
      ),
      bookingItems: buildBookingDiffItems(bookings, targetPii.id),
      piiFields: CONTACT_INFO_KEYS.map(bindFirst(contactFieldDiff)(input)),
      version: reviewVersion(targetPii, sourcePii, [
        bookings,
        choices,
        freeTexts,
      ]),
    }),
  );
};

/** Build the preview and its version from the same rows. */
export const buildAttendeeMergeDiff = (
  input: BuildAttendeeMergeDiffInput,
): Promise<AttendeeMergeDiff> =>
  runWithPrimaryReads(() => readPart(mergeDiffPart(input)));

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

  const summary: AttendeeMergeApplySummary = {
    answersCleared,
    answersTakenFromSource,
    bookingsCredited,
    bookingsMoved,
    bookingsReplacedTarget,
    bookingsSkipped,
    bookingsWrittenOff,
  };

  return withTransaction<AttendeeMergeApplyResult>(async (tx) => {
    const version = await currentReviewOrNull(tx, targetId, sourceId);
    if (version === null) return { refusal: "missing" };
    if (version !== diff.version) return { refusal: "changed" };
    await assertRowsFreeToMove(tx, [targetId, sourceId], "merge");
    await tx.batch([...allStatements, ...adjustmentInserts]);
    await saveAttendeeAnswersTx(tx, answerSave);
    await input.updateTargetPii(tx);
    return { summary };
  });
};
