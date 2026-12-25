/** Admin attendee merge preview reads, decision form parsing, and panel. */

import { decryptPiiBlob } from "#db/attendees/pii.ts";
import { mergeCustomerPart } from "#db/attendees/tokens.ts";
import { knownPart, type PagePart, projectPart } from "#db/fill-together.ts";
import { loadPaymentMoveSnapshot } from "#db/payment-admit-move.ts";
import { mapNotNullish } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import { prefixedBoxName } from "#shared/forms/prefixed-name.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import { mergeDiffPart } from "#shared/merge/attendee-merge.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
} from "#shared/merge/attendee-merge-types.ts";
import { conflictBookingEntries } from "#shared/merge/diff-rules.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { AttendeeMergePanel } from "#templates/admin/attendees/merge-panel.tsx";
import type { Attendee, ContactInfo } from "#types";

export type MergeSourceLookup = ContactInfo &
  Pick<
    Attendee,
    | "email_owed"
    | "email_pending"
    | "pii_blob"
    | "status_id"
    | "webhooks_pending"
  > & {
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
    const key = await requireRequestPrivateKey();
    const pii = await decryptPiiBlob(row.pii_blob, key);
    return { ...row, ...pii, ticket_token: pii.ticket_token };
  });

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

export const mergePanelPart = (
  target: Attendee,
  token: string | null,
): PagePart<JSX.Element> => {
  if (!token) return knownPart(AttendeeMergePanel(target, null, null));
  return projectPart(mergeSourcePart(token), (source) =>
    mergePreview(target, token, source),
  );
};

const mergePreview = async (
  target: Attendee,
  token: string,
  source: MergeSourceLookup | null,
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
  const diffPart = mergeDiffPart({ sourcePii: source, targetPii: target });
  const paymentMove = await loadPaymentMoveSnapshot(
    [target.id, source.id],
    diffPart.reads,
  );
  const admission = paymentMove.admission.merge;
  if (admission.kind === "blocked") {
    return AttendeeMergePanel(target, panelSource, token, admission.reason);
  }
  const diff = await diffPart.rows();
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
