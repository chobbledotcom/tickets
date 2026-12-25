/**
 * Admin attendee merge routes
 */

import { logActivity } from "#db/activity-log.ts";
import { decryptAttendeeOrNull } from "#db/attendees/pii.ts";
import { getAttendeeRaw } from "#db/attendees/queries.ts";
import { updateAttendeePII } from "#db/attendees/update.ts";
import type { TxScope } from "#db/client.ts";
import { syncAttendeeContactTokens } from "#db/contact-tokens.ts";
import { readPart } from "#db/fill-together.ts";
import { orRefusal } from "#db/payment-admit-move.ts";
import { filter, map, pipe } from "#fp";
import { t } from "#i18n";
import {
  type MergeSourceLookup,
  mergeSourcePart,
  parseMergeDecisionForm,
} from "#routes/admin/attendees-merge-preview.ts";
import { formGuard, formPolicyFor } from "#routes/auth.ts";
import {
  type AttendeeRouteParams,
  createEntityHandler,
} from "#routes/entity.ts";
import { errorRedirect, notFoundResponse, redirect } from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { contactInfoFrom } from "#shared/contact-info.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  applyAttendeeMerge,
  buildAttendeeMergeDiff,
} from "#shared/merge/attendee-merge.ts";
import type {
  AttendeeMergeApplySummary,
  AttendeeMergeDecisionInput,
  AttendeeMergeDiff,
} from "#shared/merge/attendee-merge-types.ts";
import { validateAttendeeMergeDecision } from "#shared/merge/diff-rules.ts";
import type { ParamsRoute } from "#shared/response-steps.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import type { Attendee } from "#types";

/** Load and decrypt a target attendee by ID for merge operations */
const loadMergeTarget = async (
  attendeeId: number,
): Promise<Attendee | null> => {
  const pk = await requireRequestPrivateKey();
  const raw = await getAttendeeRaw(attendeeId);
  return decryptAttendeeOrNull(raw, pk);
};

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
  mergePanel: string,
  target: Attendee,
  source: MergeSourceLookup,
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
      : errorRedirect(mergePanel, t("attendees.merge_changed"));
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

const mergeHandler = createEntityHandler<AttendeeRouteParams, Attendee>(
  ({ attendeeId }) => loadMergeTarget(attendeeId),
)(
  formGuard(
    formPolicyFor(adminDestinationAt("/admin/attendees/:attendeeId/merge")),
  ),
);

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
      return errorRedirect(mergePanel, validation.errors.join("; "));
    }
    return orRefusal(
      () => applyMergeDecisions(mergePanel, target, source, diff, decision),
      (message) => errorRedirect(mergePanel, message),
    );
  },
);
