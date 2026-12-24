/**
 * Admin attendee merge routes
 */

import { logActivity } from "#db/activity-log.ts";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { decryptAttendeeOrNull, decryptPiiBlob } from "#db/attendees/pii.ts";
import {
  getAttendeeRaw,
  mergeBookingsByTokenPart,
  mergeBookingsPart,
} from "#db/attendees/queries.ts";
import { mergeCustomerPart } from "#db/attendees/tokens.ts";
import { updateAttendeePII } from "#db/attendees/update.ts";
import type { TxScope } from "#db/client.ts";
import { syncAttendeeContactTokens } from "#db/contact-tokens.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { loadPaymentMoveSnapshot, orRefusal } from "#db/payment-admit-move.ts";
import { assignedQuestionsPart } from "#db/questions/queries.ts";
import { filter, map, mapNotNullish, pipe, unique } from "#fp";
import { t } from "#i18n";
import { formGuard, formPolicyFor } from "#routes/auth.ts";
import {
  type AttendeeRouteParams,
  createEntityHandler,
} from "#routes/entity.ts";
import { errorRedirect, redirect } from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { contactInfoFrom, pickContactInfo } from "#shared/contact-info.ts";
import type { FormParams } from "#shared/form-data.ts";
import { prefixedBoxName } from "#shared/forms/prefixed-name.ts";
import {
  applyAttendeeMerge,
  buildAttendeeMergeDiff,
  mergeDiffFromParts,
  mergeDiffParts,
} from "#shared/merge/attendee-merge.ts";
import type {
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
} from "#shared/merge/attendee-merge-types.ts";
import {
  conflictBookingEntries,
  validateAttendeeMergeDecision,
} from "#shared/merge/diff-rules.ts";
import type { ParamsRoute } from "#shared/response-steps.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { AttendeeMergePanel } from "#templates/admin/attendees/merge-panel.tsx";
import type { Attendee, ContactInfo } from "#types";

/** Load and decrypt a target attendee by ID for merge operations */
const loadMergeTarget = async (
  attendeeId: number,
): Promise<Attendee | null> => {
  const pk = await requireRequestPrivateKey();
  const raw = await getAttendeeRaw(attendeeId);
  return decryptAttendeeOrNull(raw, pk);
};

type MergeSourceLookup = ContactInfo &
  Pick<Attendee, "email_owed" | "email_pending" | "webhooks_pending"> & {
    id: number;
    lat: string;
    lng: string;
    payment_id: string;
    ticket_token: string;
  };

const mergeSourcePart = (token: string): PagePart<MergeSourceLookup | null> =>
  projectPart(mergeCustomerPart(token), async (row) => {
    if (!row) return null;
    const { pii_blob, ...customer } = row;
    const key = await requireRequestPrivateKey();
    return { ...customer, ...(await decryptPiiBlob(pii_blob, key)) };
  });

type MergeSummary = Awaited<ReturnType<typeof applyAttendeeMerge>>["summary"];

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

const buildMergeDiffFor = (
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

/** Update target attendee PII based on merge decisions */
const updateTargetPiiFromDecision = async (
  attendeeId: number,
  decision: AttendeeMergeDecisionInput,
  source: MergeSourceLookup,
  target: Attendee,
  transaction: TxScope,
): Promise<void> => {
  // Each contact value comes off the side the operator's decision names.
  const contact = contactInfoFrom((field) =>
    decision.pii[field] === "source" ? source[field] : target[field],
  );
  // The pin follows whichever side's address the operator keeps. When the kept
  // side has no pin but the OTHER side pinned the very same address text, keep
  // that pin. Identical addresses render as one "(same)" value on the merge
  // form, so dropping the only pin there is a silent loss.
  const kept = decision.pii.address === "source" ? source : target;
  const other = kept === source ? target : source;
  const keptIsPinned = Boolean(kept.lat && kept.lng);
  const addressFrom =
    keptIsPinned || kept.address !== other.address ? kept : other;
  const { email, phone } = contact;
  await updateAttendeePII(
    attendeeId,
    {
      ...contact,
      lat: addressFrom.lat,
      lng: addressFrom.lng,
      payment_id: target.payment_id,
      ticket_token: target.ticket_token,
    },
    transaction,
  );
  // The target keeps its ticket token, but the merge can switch its kept email
  // or phone to the source's value. The token follows whichever contact now
  // owns it. The deleted source's token stays stale and filtered out on read.
  await syncAttendeeContactTokens(
    {
      after: { email, phone },
      before: { email: target.email, phone: target.phone },
      firstRealBooking: false,
      hasBooking: true,
      privateKey: await requireRequestPrivateKey(),
      source: "admin",
      ticketToken: target.ticket_token,
    },
    transaction,
  );
};

/** Build labeled count strings from summary fields, omitting zero-count entries */
const mergeCountParts = (fields: [number, string][]): string[] =>
  pipe(
    filter(([count]: [number, string]) => count > 0),
    map(([count, label]) => `${count} ${label}`),
  )(fields);

/** The booking-movement counts every merge message leads with, before each
 *  surface adds its own (the log is fuller, and the flash is a short
 *  confirmation). */
const bookingMoveParts = (summary: MergeSummary): [number, string][] => [
  [summary.bookingsMoved, "order(s) moved"],
  [summary.bookingsSkipped, "order(s) skipped"],
];

/** Build a merge message's parts: a lead line, then the changed-count phrases
 * (the shared booking moves, plus the surface's own extra counts). */
const mergeMessageParts =
  (
    lead: (sourceName: string, mergedPiiName: string) => string,
    extraCounts: (summary: MergeSummary) => [number, string][],
  ) =>
  (
    summary: MergeSummary,
    sourceName: string,
    mergedPiiName: string,
  ): string[] => [
    lead(sourceName, mergedPiiName),
    ...mergeCountParts([...bookingMoveParts(summary), ...extraCounts(summary)]),
  ];

/** Build activity log message parts for a merge summary */
const buildMergeLogParts = mergeMessageParts(
  (sourceName, mergedPiiName) =>
    `Customer '${sourceName}' merged into '${mergedPiiName}'`,
  (summary) => [
    [summary.bookingsReplacedTarget, "order(s) replaced"],
    [summary.bookingsCredited, "payment(s) kept as credit"],
    [summary.bookingsWrittenOff, "payment(s) written off"],
    [summary.answersTakenFromSource, "answer(s) from source"],
    [summary.answersCleared, "answer(s) cleared"],
  ],
);

/** Build flash message parts for a merge */
const buildMergeFlashParts = mergeMessageParts(
  (sourceName, mergedPiiName) => `Merged ${sourceName} into ${mergedPiiName}`,
  (summary) => [
    [summary.bookingsCredited, "payment(s) credited"],
    [summary.bookingsWrittenOff, "payment(s) written off"],
  ],
);

/** Validate merge POST preconditions, returning an error Response or the source */
const validateMergePostInput = async (
  attendeeId: number,
  form: FormParams,
): Promise<
  | { ok: true; source: MergeSourceLookup; sourceToken: string }
  | { ok: false; response: Response }
> => {
  const actionsTab = `/admin/attendees/${attendeeId}/actions`;
  const sourceToken = form.getString("sourceToken");
  if (!sourceToken) {
    return {
      ok: false,
      response: errorRedirect(actionsTab, t("attendees.merge_source_required")),
    };
  }

  const source = await readPart(mergeSourcePart(sourceToken));
  if (!source) {
    return {
      ok: false,
      response: errorRedirect(
        `${actionsTab}?token=${encodeURIComponent(sourceToken)}`,
        t("attendees.merge_source_token_not_found"),
      ),
    };
  }

  if (source.id === attendeeId) {
    return {
      ok: false,
      response: errorRedirect(actionsTab, t("attendees.merge_self_refusal")),
    };
  }

  return { ok: true, source, sourceToken };
};

/** Apply merge decisions and return the success redirect response */
const applyMergeDecisions = async (
  attendeeId: number,
  target: Attendee,
  source: MergeSourceLookup,
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): Promise<Response> => {
  const result = await applyAttendeeMerge({
    decision,
    diff,
    privateKey: await requireRequestPrivateKey(),
    sourceId: source.id,
    targetId: attendeeId,
    // The merged PII writes with the merge, so its failure rolls the delete back.
    updateTargetPii: (tx) =>
      updateTargetPiiFromDecision(attendeeId, decision, source, target, tx),
  });

  const mergedPiiName =
    decision.pii.name === "source" ? source.name : target.name;
  const { summary } = result;
  await logActivity(
    buildMergeLogParts(summary, source.name, mergedPiiName).join(". "),
    target.listing_id,
    attendeeId,
  );

  return redirect(
    `/admin/attendees/${attendeeId}`,
    buildMergeFlashParts(summary, source.name, mergedPiiName).join(". "),
    true,
  );
};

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
const parseMergeDecisionForm = (
  form: FormParams,
  diff: AttendeeMergeDiff,
): AttendeeMergeDecisionInput => ({
  answers: parseAnswerDecisions(form, diff),
  bookings: parseBookingDecisions(form, diff),
  money: parseMoneyDecisions(form, diff),
  pii: parsePiiDecisions(form, diff),
  version: form.getString("mergeVersion"),
});

const mergeHandler = createEntityHandler<AttendeeRouteParams, Attendee>(
  ({ attendeeId }) => loadMergeTarget(attendeeId),
)(
  formGuard(
    formPolicyFor(adminDestinationAt("/admin/attendees/:attendeeId/merge")),
  ),
);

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
    return AttendeeMergePanel(target, source, token, admission.reason);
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
  return AttendeeMergePanel(target, source, token, undefined, diff);
};

/** Handle POST /admin/attendees/:attendeeId/merge — validate + apply decisions */
export const handleMergePost: ParamsRoute<AttendeeRouteParams> = mergeHandler(
  async (target, _session, form) => {
    const input = await validateMergePostInput(target.id, form);
    if (!input.ok) return input.response;
    const { source, sourceToken } = input;
    const bookings = await readPage({
      sourceBookings: mergeBookingsPart(source.id),
      targetBookings: mergeBookingsPart(target.id),
    });
    const diff = await buildMergeDiffFor(target, source, bookings);
    const decision = parseMergeDecisionForm(form, diff);
    // Anything that stops the merge sends the operator back to the Actions
    // tab's merge panel. There the decision radios reset, as always, but the
    // message flashes and the search re-runs.
    const mergePanel = `/admin/attendees/${target.id}/actions?token=${encodeURIComponent(
      sourceToken,
    )}`;
    const validation = validateAttendeeMergeDecision(diff, decision);
    if (!validation.valid) {
      return errorRedirect(mergePanel, validation.errors.join("; "));
    }
    return orRefusal(
      () => applyMergeDecisions(target.id, target, source, diff, decision),
      (message) => errorRedirect(mergePanel, message),
    );
  },
);
