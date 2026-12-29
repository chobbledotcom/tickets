/** Admin attendee merge preview reads, decision form parsing, and panel. */

import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { decryptPiiBlob } from "#db/attendees/pii.ts";
import { mergeBookingsByTokenPart } from "#db/attendees/queries.ts";
import { mergeCustomerPart } from "#db/attendees/tokens.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPart,
} from "#db/fill-together.ts";
import { loadPaymentMoveSnapshot } from "#db/payment-admit-move.ts";
import { assignedQuestionsPart } from "#db/questions/queries.ts";
import { mapNotNullish, unique } from "#fp";
import { pickContactInfo } from "#shared/contact-info.ts";
import type { FormParams } from "#shared/form-data.ts";
import { prefixedBoxName } from "#shared/forms/prefixed-name.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import {
  buildAttendeeMergeDiff,
  mergeDiffFromParts,
  mergeDiffParts,
} from "#shared/merge/attendee-merge.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
} from "#shared/merge/attendee-merge-types.ts";
import { conflictBookingEntries } from "#shared/merge/diff-rules.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { Attendee, ContactInfo } from "#types";
import { AttendeeMergePanel } from "./merge-panel.tsx";

export type MergeSourceLookup = ContactInfo &
  Pick<Attendee, "email_owed" | "email_pending" | "webhooks_pending"> & {
    id: number;
    lat: string;
    lng: string;
    ticket_token: string;
  };

export const mergeSourcePart = (
  token: string,
): PagePart<MergeSourceLookup | null> =>
  projectPart(mergeCustomerPart(token), async (row) => {
    if (!row) return null;
    const { pii_blob, ...customer } = row;
    const key = await requireRequestPrivateKey();
    const pii = await decryptPiiBlob(pii_blob, key);
    return { ...customer, ...pii, ticket_token: pii.ticket_token };
  });

const mergeDiffInput = (
  target: Attendee,
  source: MergeSourceLookup,
  targetBookings: ListingAttendeeRow[],
  sourceBookings: ListingAttendeeRow[],
) => ({
  sourceBookings,
  sourceId: source.id,
  sourcePii: pickContactInfo(source),
  targetBookings,
  targetId: target.id,
  targetPii: pickContactInfo(target),
});

const mergeAssignedQuestions = (
  targetBookings: ListingAttendeeRow[],
  sourceBookings: ListingAttendeeRow[],
) => {
  const ids = unique(
    [...targetBookings, ...sourceBookings].map((row) => row.listing_id),
  );
  return projectPart(
    assignedQuestionsPart(ids),
    (assigned) => assigned.questions,
  );
};

export const buildMergeDiffFor = (
  target: Attendee,
  source: MergeSourceLookup,
  {
    targetBookings,
    sourceBookings,
  }: {
    targetBookings: ListingAttendeeRow[];
    sourceBookings: ListingAttendeeRow[];
  },
): Promise<AttendeeMergeDiff> =>
  buildAttendeeMergeDiff(
    mergeDiffInput(target, source, targetBookings, sourceBookings),
    mergeAssignedQuestions(targetBookings, sourceBookings),
  );

/**
 * Reads one of a set of choices off the form. A value we do not know falls
 * back, and a fallback of `undefined` leaves the choice to the operator.
 */
const oneChoiceOf =
  <TChoice extends string, TFallback extends TChoice | undefined>(
    known: readonly TChoice[],
    fallback: TFallback,
  ): ((raw: string) => TChoice | TFallback) =>
  (raw) =>
    known.find((choice) => choice === raw) ?? fallback;

/** Which side a PII field takes. Anything but "source" keeps the target. */
const toPiiChoice = oneChoiceOf(["source", "target"], "target");

/** One decision per key, read from the form field that `boxName` names. */
const keyedDecisions =
  <Choice>(
    boxName: (key: string) => string,
    toChoice: (raw: string) => Choice,
  ) =>
  (form: FormParams, keys: readonly string[]): Record<string, Choice> =>
    Object.fromEntries(
      keys.map((key) => [key, toChoice(form.getString(boxName(key)))]),
    );

/** Parse PII decisions from form (each field: "source" or "target") */
const parsePiiDecisions = (form: FormParams, diff: AttendeeMergeDiff) =>
  keyedDecisions((field: string) => prefixedBoxName("pii", field), toPiiChoice)(
    form,
    diff.piiFields.map((field) => field.field),
  );

/** Normalize a raw answer choice string into a MergeAnswerChoice */
const toAnswerChoice = oneChoiceOf(["source", "clear", "target"], "target");

/** Parse answer decisions from form (only conflicting items) */
const parseAnswerDecisions = (form: FormParams, diff: AttendeeMergeDiff) =>
  keyedDecisions((key) => `answer${key}`, toAnswerChoice)(
    form,
    diff.answerItems
      .filter((item) => item.conflict)
      .map((item) => String(item.questionId)),
  );

/** Normalize a raw booking choice string into a MergeBookingChoice */
const toBookingChoice = oneChoiceOf(
  ["take_source", "skip_source", "keep_target"],
  "keep_target",
);

/** Build a per-conflict decision Record by parsing each NON-moveable booking's
 *  form field (keyed by "listingId:startAt"). A `parse` result of `undefined`
 *  leaves the entry out. A blank money choice stays absent, and validation can
 *  demand it. `toBookingChoice` always resolves, so it fills every row. */
const parseConflictDecisions = <T>(
  diff: AttendeeMergeDiff,
  parse: (key: string) => T | undefined,
): Record<string, T> =>
  Object.fromEntries(
    mapNotNullish(({ key }: { key: string }): [string, T] | null => {
      const value = parse(key);
      return value === undefined ? null : [key, value];
    })(conflictBookingEntries(diff)),
  );

/** Reads one decision per conflicting booking, from the fields a prefix names. */
const conflictDecisions =
  <T>(prefix: string, toChoice: (raw: string) => T | undefined) =>
  (form: FormParams, diff: AttendeeMergeDiff): Record<string, T> =>
    parseConflictDecisions(diff, (key) =>
      toChoice(form.getString(`${prefix}${key}`)),
    );

/** Parse booking decisions from form (only non-moveable items) */
const parseBookingDecisions = conflictDecisions("booking", toBookingChoice);

/** Normalize a raw money choice. An empty or unknown value stays ABSENT, so
 *  validation can require an explicit decision (decision 17, never defaulted). */
const toMoneyChoice = oneChoiceOf(["credit", "writeoff"], undefined);

/** Parse money decisions from form (only conflicting items). A blank choice is
 *  omitted, so validateAttendeeMergeDecision rejects the merge until the
 *  operator decides what happens to the discarded booking's money. */
const parseMoneyDecisions = conflictDecisions("money", toMoneyChoice);

/** Parse merge decision form data into AttendeeMergeDecisionInput */
export const parseMergeDecisionForm = (
  form: FormParams,
  diff: AttendeeMergeDiff,
): AttendeeMergeDecisionInput => ({
  answers: parseAnswerDecisions(form, diff),
  bookings: parseBookingDecisions(form, diff),
  money: parseMoneyDecisions(form, diff),
  pii: parsePiiDecisions(form, diff),
  version: form.getString("mergeVersion"),
});

const mergeSourceDataPart = (token: string) =>
  combinePageParts(
    {
      bookings: mergeBookingsByTokenPart(token),
      source: mergeSourcePart(token),
    },
    ({ bookings, source }) => ({ bookings, source }),
  );

export const mergePanelPart = (
  target: Attendee,
  existing: readonly ExistingLine[],
  token: string | null,
): PagePart<JSX.Element> => {
  if (!token) return knownPart(AttendeeMergePanel(target, null, null));
  return projectPart(mergeSourceDataPart(token), ({ bookings, source }) =>
    mergePreview(target, existing, token, source, bookings),
  );
};

const mergePreview = async (
  target: Attendee,
  existing: readonly ExistingLine[],
  token: string,
  source: MergeSourceLookup | null,
  sourceBookings: ListingAttendeeRow[],
) => {
  if (!source) {
    return AttendeeMergePanel(target, null, token, "Order token not found");
  }
  if (source.id === target.id) {
    return AttendeeMergePanel(
      target,
      null,
      token,
      "Cannot merge a customer with themselves",
    );
  }
  const panelSource = { ...source, ticket_token: source.ticket_token };
  const targetBookings = existing.map(({ booking }) => booking);
  const input = mergeDiffInput(target, source, targetBookings, sourceBookings);
  const diffParts = mergeDiffParts(
    input,
    mergeAssignedQuestions(targetBookings, sourceBookings),
  );
  const paymentMove = await loadPaymentMoveSnapshot(
    [target.id, source.id],
    Object.values(diffParts).flatMap((part) => part.reads),
  );
  const admission = paymentMove.admission.merge;
  if (admission.kind === "blocked") {
    return AttendeeMergePanel(target, panelSource, token, admission.reason);
  }
  const [bookingItems, questions, sourceAnswers, targetAnswers] =
    await Promise.all([
      diffParts.bookingItems.rows(),
      diffParts.questions.rows(),
      diffParts.sourceAnswers.rows(),
      diffParts.targetAnswers.rows(),
    ]);
  const diff = mergeDiffFromParts(input, {
    bookingItems,
    questions,
    sourceAnswers,
    targetAnswers,
  });
  const saved = getSavedFormData();
  const choices =
    saved?.get("mergeVersion") === diff.version
      ? parseMergeDecisionForm(saved, diff)
      : undefined;
  return AttendeeMergePanel(
    target,
    panelSource,
    token,
    undefined,
    diff,
    choices,
  );
};
