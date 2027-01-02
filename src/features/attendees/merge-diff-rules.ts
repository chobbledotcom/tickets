// effects: pure
/**
 * Pure attendee merge diff, validation, label, and money-reversal rules.
 */

import { attendeeAccount, revenueAccount } from "#accounting/accounts.ts";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  type BookingSlotValues,
  slotOfRow,
} from "#db/attendees/booking-slot.ts";
import { map, mapNotNullish } from "#fp";
import {
  CONTACT_INFO_FIELDS,
  type ContactInfoKey,
} from "#shared/contact/info.ts";
import type { AccountRef } from "#shared/ledger/types.ts";
import { requireValue } from "#shared/required-value.ts";
import { droppedSubscriptionErrors } from "./merge-subscription-rows.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
  AttendeeMergeDiffAnswerItem,
  AttendeeMergeDiffBookingItem,
  AttendeeMergeDiffPiiField,
  AttendeeMergeValidationResult,
  BookingConflictClass,
  BuildAttendeeMergeDiffInput,
  MergeBookingChoice,
} from "./merge-types.ts";

/** The question text is absent if the listings no longer ask the question. */
export type MergeChoiceRow = {
  attendeeId: number;
  questionId: number;
  questionText: string | null;
  answerId: number;
  answerText: string;
};

/** Compare one contact field between the target and source attendees. */
export const contactFieldDiff = (
  input: BuildAttendeeMergeDiffInput,
  field: ContactInfoKey,
): AttendeeMergeDiffPiiField => {
  const { label, multiline } = CONTACT_INFO_FIELDS[field];
  const targetValue = input.targetPii[field];
  const sourceValue = input.sourcePii[field];
  return {
    field,
    label,
    multiline,
    same: targetValue === sourceValue,
    sourceValue,
    targetValue,
  };
};

/**
 * Unique slot key for a booking:
 * `listingId:startAt:parentListingId:packageGroupId`.
 */
export const bookingKey = (
  ...[listingId, startAt, parentListingId, packageGroupId]: BookingSlotValues
): string =>
  `${listingId}:${startAt ?? "null"}:${parentListingId}:${packageGroupId}`;

/** Booking key for a diff item. */
export const itemBookingKey = (item: AttendeeMergeDiffBookingItem): string =>
  bookingKey(
    item.listingId,
    item.startAt,
    item.parentListingId,
    item.packageGroupId,
  );

/** Booking key for a stored row. */
export const rowBookingKey = (row: ListingAttendeeRow): string =>
  bookingKey(...slotOfRow(row));

/** Non-moveable booking conflict items paired with their decision keys. */
export const conflictBookingEntries = (
  diff: AttendeeMergeDiff,
): Array<{ item: AttendeeMergeDiffBookingItem; key: string }> =>
  diff.bookingItems
    .filter((item) => item.conflictClass !== "moveable")
    .map((item) => ({ item, key: itemBookingKey(item) }));

/** Display label for a non-moveable booking conflict item. */
export const bookingConflictLabel = (
  item: Pick<AttendeeMergeDiffBookingItem, "conflictClass">,
): string =>
  item.conflictClass === "duplicate" ? "Duplicate" : "Conflicting metadata";

/** True when any booking item is a non-moveable conflict. */
export const hasBookingConflicts = (
  items: Pick<AttendeeMergeDiffBookingItem, "conflictClass">[],
): boolean => items.some((b) => b.conflictClass !== "moveable");

/** Display label for a non-conflicting answer item. */
export const nonConflictAnswerLabel = (
  item: AttendeeMergeDiffAnswerItem,
): { answer: string; from: string } => {
  if (item.targetAnswerText !== null) {
    return { answer: item.targetAnswerText, from: "target" };
  }
  return {
    answer: requireValue(
      item.sourceAnswerText,
      "non-conflicting answer missing source text",
    ),
    from: "source",
  };
};

const joinMapped =
  <T>(fn: (item: T) => string) =>
  (items: T[]): string =>
    map(fn)(items).join(",");

const joinAnswerEntries = joinMapped(
  ([qid, aid]: readonly [number, number]) => `${qid}=${aid}`,
);

const joinBookingKeys = joinMapped(rowBookingKey);

const joinSideAnswers = (
  answerItems: AttendeeMergeDiffAnswerItem[],
  key: "targetAnswerId" | "sourceAnswerId",
): string => {
  const entries = mapNotNullish((item: AttendeeMergeDiffAnswerItem) => {
    const answerId = item[key];
    return answerId === null ? null : ([item.questionId, answerId] as const);
  })(answerItems);
  return joinAnswerEntries(entries);
};

/** Compute a version string from diff inputs to detect stale previews. */
export const computeVersion = (
  targetId: number,
  sourceId: number,
  answerItems: AttendeeMergeDiffAnswerItem[],
  targetBookings: ListingAttendeeRow[],
  sourceBookings: ListingAttendeeRow[],
): string => {
  const parts = [
    `t:${targetId}`,
    `s:${sourceId}`,
    `ta:${joinSideAnswers(answerItems, "targetAnswerId")}`,
    `sa:${joinSideAnswers(answerItems, "sourceAnswerId")}`,
    `tb:${joinBookingKeys(targetBookings)}`,
    `sb:${joinBookingKeys(sourceBookings)}`,
  ];
  return parts.join("|");
};

/** Compare all choices, even if the listing no longer asks the question. */
export const buildAnswerDiffItems = (
  rows: MergeChoiceRow[],
  targetId: number,
): AttendeeMergeDiffAnswerItem[] => {
  const byQuestion = Map.groupBy(rows, (row) => row.questionId);
  return Array.from(byQuestion, ([qid, choices]) => {
    const ta = choices.find((row) => row.attendeeId === targetId);
    const sa = choices.find((row) => row.attendeeId !== targetId);
    const conflict =
      ta !== undefined && sa !== undefined && ta.answerId !== sa.answerId;
    return {
      conflict,
      questionId: qid,
      questionText: ta?.questionText ?? sa?.questionText ?? `Question #${qid}`,
      sourceAnswerId: sa?.answerId ?? null,
      sourceAnswerText: sa?.answerText ?? null,
      targetAnswerId: ta?.answerId ?? null,
      targetAnswerText: ta?.answerText ?? null,
    };
  });
};

/** Classify a source booking against the target booking at the same slot. */
export const classifyBooking = (
  sb: ListingAttendeeRow,
  tb: ListingAttendeeRow | null,
): BookingConflictClass => {
  if (!tb) return "moveable";
  // Compare refund status too so a row differing only in refund state stays
  // conflicting metadata rather than a silent duplicate.
  if (
    tb.quantity === sb.quantity &&
    tb.price_paid === sb.price_paid &&
    tb.checked_in === sb.checked_in &&
    tb.refunded === sb.refunded
  ) {
    return "duplicate";
  }
  return "conflicting_metadata";
};

/** The recognised sale amount discarded by the chosen booking decision. */
const discardedSaleAmount = (
  item: AttendeeMergeDiffBookingItem,
  bookingChoice: MergeBookingChoice | undefined,
): number => {
  if (bookingChoice === "take_source") return item.targetSaleAmount;
  return item.sourceSaleAmount;
};

const answerDecisionErrors = (
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): string[] =>
  mapNotNullish((item: AttendeeMergeDiffAnswerItem) =>
    item.conflict && !decision.answers[String(item.questionId)]
      ? `Missing decision for question: ${item.questionText}`
      : null,
  )(diff.answerItems);

type ConflictBookingEntry = ReturnType<typeof conflictBookingEntries>[number];

const bookingDecisionError =
  (decision: AttendeeMergeDecisionInput) =>
  ({ item, key }: ConflictBookingEntry): string | null => {
    const label = `Listing #${item.listingId}${
      item.startAt ? ` (${item.startAt.slice(0, 10)})` : ""
    }`;
    const bookingChoice = decision.bookings[key];
    if (!bookingChoice) return `Missing decision for booking: ${label}`;
    return discardedSaleAmount(item, bookingChoice) > 0 && !decision.money[key]
      ? `Missing money decision for booking: ${label}`
      : null;
  };

const bookingDecisionErrors = (
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): string[] =>
  mapNotNullish(bookingDecisionError(decision))(conflictBookingEntries(diff));

/** True when the merge copies the source booking onto the target attendee. */
export const copiesSourceBooking = (
  item: AttendeeMergeDiffBookingItem,
  decision: AttendeeMergeDecisionInput,
): boolean =>
  item.conflictClass === "moveable" ||
  decision.bookings[itemBookingKey(item)] === "take_source";

const strandsPayment = (
  item: AttendeeMergeDiffBookingItem,
  decision: AttendeeMergeDecisionInput,
): boolean => {
  if (!copiesSourceBooking(item, decision)) return false;
  if (item.sourceBooking.quantity !== 0) return false;
  const target = item.targetBooking;
  return (
    item.sourceBooking.price_paid > 0 ||
    (target !== null && target.price_paid > 0)
  );
};

const strandedPaymentErrors = (
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): string[] =>
  diff.bookingItems
    .filter((item) => strandsPayment(item, decision))
    .map(
      (item) =>
        `Listing #${item.listingId}: a no-quantity line would strand a recorded payment — refund or retarget it before merging.`,
    );

/** Validate that operator decisions cover every required conflict. */
export const validateAttendeeMergeDecision = (
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): AttendeeMergeValidationResult => {
  if (decision.version !== diff.version) {
    return {
      errors: [
        "The merge preview is out of date. Please reload and try again.",
      ],
      valid: false,
    };
  }

  const errors = [
    ...answerDecisionErrors(diff, decision),
    ...bookingDecisionErrors(diff, decision),
    ...strandedPaymentErrors(diff, decision),
    ...droppedSubscriptionErrors(diff.bookingItems, (item) =>
      copiesSourceBooking(item, decision),
    ),
  ];

  return errors.length > 0 ? { errors, valid: false } : { valid: true };
};

/** One writeoff adjustment moving an account balance by a signed delta. */
type MoneyReversal = {
  account: AccountRef;
  delta: number;
  keyParts: (string | number)[];
};

/**
 * Build decision-17 writeoff adjustment legs for discarded paid conflicts.
 * Each paid conflict un-bills the discarded sale from listing revenue.
 * A credit choice moves that amount to the target attendee account.
 */
export const moneyReversalLegs = (
  targetId: number,
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): { legs: MoneyReversal[]; credited: number; writtenOff: number } => {
  const paidConflicts = conflictBookingEntries(diff).flatMap(
    ({ item, key }) => {
      // Every conflict carries a booking choice after validation.
      const amount = discardedSaleAmount(item, decision.bookings[key]);
      return amount > 0
        ? [{ amount, credit: decision.money[key] === "credit", item, key }]
        : [];
    },
  );
  const legs: MoneyReversal[] = paidConflicts.flatMap(
    ({ amount, credit, item, key }) => [
      {
        account: revenueAccount(item.listingId),
        delta: -amount,
        keyParts: ["merge-unbill", targetId, key],
      },
      ...(credit
        ? [
            {
              account: attendeeAccount(targetId),
              delta: amount,
              keyParts: ["merge-credit", targetId, key],
            },
          ]
        : []),
    ],
  );
  const credited = paidConflicts.filter((entry) => entry.credit).length;
  return {
    credited,
    legs,
    writtenOff: paidConflicts.length - credited,
  };
};
