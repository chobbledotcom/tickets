/**
 * Admin attendee merge routes
 */

import { logActivity } from "#db/activity-log.ts";
import { decryptAttendeeOrNull } from "#db/attendees/pii.ts";
import {
  getAttendeeRaw,
  getAttendeeRawByToken,
} from "#db/attendees/queries.ts";
import { updateAttendeePII } from "#db/attendees/update.ts";
import type { TxScope } from "#db/client.ts";
import { syncAttendeeContactTokens } from "#db/contact-tokens.ts";
import { loadPaymentMoveSnapshot, orRefusal } from "#db/payment-admit-move.ts";
import { filter, map, mapNotNullish, pipe } from "#fp";
import { t } from "#i18n";
import { formGuard, formPolicyFor } from "#routes/auth.ts";
import {
  type AttendeeRouteParams,
  createEntityHandler,
} from "#routes/entity.ts";
import { errorRedirect, notFoundResponse, redirect } from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { contactInfoFrom } from "#shared/contact-info.ts";
import { getConflictPage, staleEditMessage } from "#shared/flash-context.ts";
import type { FormParams } from "#shared/form-data.ts";
import { prefixedBoxName } from "#shared/forms/prefixed-name.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
import {
  applyAttendeeMerge,
  buildAttendeeMergeDiff,
} from "#shared/merge/attendee-merge.ts";
import type {
  AttendeeMergeApplySummary,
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
import type { Attendee } from "#types";

const loadMergeSource = async (token: string) =>
  decryptAttendeeOrNull(
    await getAttendeeRawByToken(token),
    await requireRequestPrivateKey(),
  );

/** Update target attendee PII based on merge decisions */
const updateTargetPiiFromDecision = async (
  attendeeId: number,
  decision: AttendeeMergeDecisionInput,
  source: Attendee,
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
const bookingMoveParts = (
  summary: AttendeeMergeApplySummary,
): [number, string][] => [
  [summary.bookingsMoved, "order(s) moved"],
  [summary.bookingsSkipped, "order(s) skipped"],
];

/** Build a merge message's parts: a lead line, then the changed-count phrases
 * (the shared booking moves, plus the surface's own extra counts). */
const mergeMessageParts =
  (
    lead: (sourceName: string, mergedPiiName: string) => string,
    extraCounts: (summary: AttendeeMergeApplySummary) => [number, string][],
  ) =>
  (
    summary: AttendeeMergeApplySummary,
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
  | { ok: true; source: Attendee; sourceToken: string }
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

  const source = await loadMergeSource(sourceToken);
  if (!source) {
    return {
      ok: false,
      response: errorRedirect(
        actionsTab,
        t("attendees.merge_source_token_not_found"),
        undefined,
        404,
      ),
    };
  }

  if (source.id === attendeeId) {
    return {
      ok: false,
      response: errorRedirect(
        actionsTab,
        t("attendees.merge_self_refusal"),
        undefined,
        409,
      ),
    };
  }

  return { ok: true, source, sourceToken };
};

/** Apply merge decisions and return the success redirect response */
const applyMergeDecisions = async (
  mergePanel: string,
  target: Attendee,
  source: Attendee,
  diff: AttendeeMergeDiff,
  decision: AttendeeMergeDecisionInput,
): Promise<Response> => {
  const attendeeId = target.id;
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

  if ("refusal" in result) {
    return result.refusal === "missing"
      ? notFoundResponse()
      : errorRedirect(
          mergePanel,
          staleEditMessage(t("attendees.merge_changed")),
          undefined,
          409,
        );
  }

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
  async ({ attendeeId }) =>
    decryptAttendeeOrNull(
      await getAttendeeRaw(attendeeId),
      await requireRequestPrivateKey(),
    ),
)(
  formGuard(
    formPolicyFor(adminDestinationAt("/admin/attendees/:attendeeId/merge")),
  ),
);

/**
 * Build the merge panel for the attendee page's Actions tab. It holds the
 * token search form alone. When a `?token=` search is in flight, it holds the
 * source preview and decision form. The message shows inline when the token
 * does not resolve.
 */
export const loadMergePanel = async (
  target: Attendee,
  token: string,
): Promise<JSX.Element> => {
  if (!token) return AttendeeMergePanel(target, null, null);
  const source = await loadMergeSource(token);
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
  const admission = (await loadPaymentMoveSnapshot([target.id, source.id]))
    .admission.merge;
  if (admission.kind === "blocked") {
    return AttendeeMergePanel(target, source, token, admission.reason);
  }
  const diff = await buildAttendeeMergeDiff({
    sourcePii: source,
    targetPii: target,
  });
  const saved = getSavedFormData();
  const choices =
    !getConflictPage() && saved?.get("mergeVersion") === diff.version
      ? parseMergeDecisionForm(saved, diff)
      : undefined;
  return AttendeeMergePanel(target, source, token, undefined, diff, choices);
};

/** Handle POST /admin/attendees/:attendeeId/merge — validate + apply decisions */
export const handleMergePost: ParamsRoute<AttendeeRouteParams> = mergeHandler(
  async (target, _session, form) => {
    const input = await validateMergePostInput(target.id, form);
    if (!input.ok) return input.response;
    const { source, sourceToken } = input;
    const diff = await buildAttendeeMergeDiff({
      sourcePii: source,
      targetPii: target,
    });
    const decision = parseMergeDecisionForm(form, diff);
    // Show the current preview with the reason that the merge stopped.
    const mergePanel = `/admin/attendees/${target.id}/actions?token=${encodeURIComponent(
      sourceToken,
    )}`;
    const validation = validateAttendeeMergeDecision(diff, decision);
    if (!validation.valid) {
      const message = validation.errors.join("; ");
      return errorRedirect(
        mergePanel,
        decision.version === diff.version ? message : staleEditMessage(message),
        undefined,
        validation.conflict ? 409 : 422,
      );
    }
    return orRefusal(
      () => applyMergeDecisions(mergePanel, target, source, diff, decision),
      (message) => errorRedirect(mergePanel, message, undefined, 409),
    );
  },
);
