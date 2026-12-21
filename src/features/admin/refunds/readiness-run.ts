import type { LoadedRefundAttendee } from "#db/payment-claim/take.ts";
import { t } from "#i18n";
import { PAYMENT_REVIEW_RETIREMENT } from "#payment/review.ts";
import { requestProviderRefund } from "#shared/provider-refunds.ts";
import { getSubrequestRemaining } from "#shared/subrequest-budget.ts";
import {
  REFRESH_BUDGET_MESSAGE,
  REFUND_BUDGET_MESSAGES,
  type RefundBudgetAudience,
  type RefundReadinessAction,
  type RefundReadinessBudget,
  type RefundReadinessBudgetCheckpoint,
  refundReadinessFits,
} from "./budget.ts";
import { loadedRefundAttendee, type RefundCandidate } from "./candidates.ts";
import {
  type HeldRefundWork,
  type RowClaim,
  underAttendeeClaim,
} from "./claim.ts";
import type {
  ReadyRefundCandidate,
  RefundReadinessResult,
} from "./readiness.ts";
import { rememberReadinessFailureFindings } from "./readiness-findings.ts";
import { refundReadinessMessage } from "./readiness-problem.ts";
import { type RefundNotStartedReason, reportRefundProblem } from "./report.ts";
import { recordReviewChange } from "./row-reviews.ts";

type FailedReadiness = Extract<RefundReadinessResult, { kind: "not_ready" }>;
type BlockedRefundRun = { kind: "blocked" };

const SHARED_REFERENCE_MESSAGE =
  "This payment reference is attached to more than one payment row. An owner must review it before any automatic refund can continue.";

type RefundReadinessRunBase<TResult> = {
  candidates: readonly RefundCandidate[];
  changedMessage: string;
  claim: RowClaim;
  listingId: number;
  notReady: (message: string, status: 409 | 502 | 503) => TResult;
  prepare: (
    candidates: readonly RefundCandidate[],
    claim: HeldRefundWork["claim"],
    alreadyReturned: ReadonlySet<string>,
  ) => Promise<RefundReadinessResult>;
  request?: typeof requestProviderRefund;
  ready: (
    candidates: ReadyRefundCandidate[],
    held: HeldRefundWork,
  ) => Promise<TResult>;
};

type RefundReadinessRun<TResult> = RefundReadinessRunBase<TResult> &
  (
    | {
        action: Extract<RefundReadinessAction, "refund">;
        budgetAudience: RefundBudgetAudience;
      }
    | {
        action: Extract<RefundReadinessAction, "refresh">;
        budgetAudience?: never;
      }
  );

const REVIEW_REQUIRED_MESSAGE =
  "This payment still needs owner review. Refresh or correct the payment evidence before another refund.";
const MONEY_RECORD_REQUIRED_MESSAGE =
  "This returned payment is not recorded in Money yet. Refresh the payment status before another refund.";

const reportCandidateProblems = (
  run: RefundReadinessRun<unknown>,
  candidates: readonly RefundCandidate[],
  reason: RefundNotStartedReason,
): void => {
  for (const candidate of candidates) {
    reportRefundProblem(
      {
        action: run.action,
        attendeeId: candidate.attendee.id,
        kind: "not_started",
        reason,
      },
      run.listingId,
    );
  }
};

const sharedRowSessionIds = (held: HeldRefundWork): Set<string> =>
  new Set(
    [...held.shared.values()].flatMap((representations) =>
      representations.map(({ sessionId }) => sessionId),
    ),
  );

/** Record why a claimed run cannot establish complete provider evidence. */
const reportReadinessFailure = async (
  run: RefundReadinessRun<unknown>,
  candidates: readonly RefundCandidate[],
  readiness: FailedReadiness,
  held: HeldRefundWork,
): Promise<string> => {
  const message = refundReadinessMessage(readiness);
  await rememberReadinessFailureFindings(
    candidates,
    readiness,
    held,
    run.request ?? requestProviderRefund,
  );
  reportCandidateProblems(run, candidates, readiness.reason);
  return message;
};

/** Park every exact representation before provider preparation can run. */
const reportSharedReference = (
  run: RefundReadinessRun<unknown>,
  held: HeldRefundWork,
): string => {
  for (const sessionId of sharedRowSessionIds(held)) {
    recordReviewChange(held.findings, sessionId, {
      kind: "review",
      reason: { kind: "shared_reference" },
    });
  }
  reportCandidateProblems(run, run.candidates, "shared_reference");
  return SHARED_REFERENCE_MESSAGE;
};

/** Make the exact indexed row set authoritative for shared-reference work. */
const reconcileSharedReferences = (held: HeldRefundWork): void => {
  const shared = sharedRowSessionIds(held);
  for (const [sessionId, reason] of held.reviews) {
    if (
      PAYMENT_REVIEW_RETIREMENT[reason.kind] === "unique_reference" &&
      !shared.has(sessionId)
    ) {
      recordReviewChange(held.findings, sessionId, {
        kind: "resolved",
        reason: "shared_reference",
      });
    }
  }
};

const hasUnresolvedReview = (held: HeldRefundWork): boolean =>
  [...held.reviews].some(
    ([sessionId]) => held.findings.reviews.get(sessionId)?.kind !== "resolved",
  );

/** A send refuses facts that only refresh is allowed to reconcile. */
type RefundAdmissionProblem = {
  message: string;
  reason: Extract<RefundNotStartedReason, "owner_review" | "unrecorded_money">;
};

const refundAdmissionProblem = (
  held: HeldRefundWork,
): RefundAdmissionProblem | null => {
  if (hasUnresolvedReview(held)) {
    return { message: REVIEW_REQUIRED_MESSAGE, reason: "owner_review" };
  }
  return held.unrecorded.size > 0
    ? { message: MONEY_RECORD_REQUIRED_MESSAGE, reason: "unrecorded_money" }
    : null;
};

/** Every operation declares whether unresolved safety work can enter it. */
const ADMISSION_BY_ACTION = {
  refresh: (_held: HeldRefundWork) => null,
  refund: refundAdmissionProblem,
} satisfies Record<
  RefundReadinessAction,
  (held: HeldRefundWork) => RefundAdmissionProblem | null
>;

const budgetFits = (budget: RefundReadinessBudget): boolean =>
  refundReadinessFits(getSubrequestRemaining(), budget);

const loadedBudgetCandidates = (
  candidates: readonly RefundCandidate[],
): LoadedRefundAttendee[] => candidates.map(loadedRefundAttendee);

const refuseForBudget = <TResult>(
  run: RefundReadinessRun<TResult>,
): TResult => {
  const message =
    run.action === "refresh"
      ? REFRESH_BUDGET_MESSAGE
      : REFUND_BUDGET_MESSAGES[run.budgetAudience];
  return run.notReady(message, 503);
};

/** The budget refusal when the remaining allowance cannot carry this
 * checkpoint's work, or null when it fits. */
const budgetRefusal = <TResult>(
  run: RefundReadinessRun<TResult>,
  candidates: LoadedRefundAttendee[],
  checkpoint: RefundReadinessBudgetCheckpoint,
  returned: ReadonlySet<string>,
): TResult | null =>
  budgetFits({ action: run.action, candidates, checkpoint, returned })
    ? null
    : refuseForBudget(run);

/** Claim the exact loaded rows, establish provider readiness, then run them. */
export const runRefundReadiness = async <TResult>(
  run: RefundReadinessRun<TResult>,
): Promise<TResult | BlockedRefundRun> => {
  const loaded = loadedBudgetCandidates(run.candidates);
  const claimRefusal = budgetRefusal(run, loaded, "before_claim", new Set());
  if (claimRefusal !== null) return claimRefusal;
  return await underAttendeeClaim(run.claim, loaded, run.listingId, {
    admissionRefused: () => refuseForBudget(run),
    admit: ({ attendees, returned }) =>
      budgetFits({
        action: run.action,
        candidates: attendees,
        checkpoint: "inside_claim",
        returned,
      }),
    blocked: (block) => {
      if (block.kind === "claim_held") {
        return { kind: "blocked" };
      }
      const message =
        block.kind === "too_many_reference_holders"
          ? t("error.payment_reference_holders_too_large")
          : run.changedMessage;
      reportCandidateProblems(run, run.candidates, block.kind);
      return run.notReady(message, 409);
    },
    work: async (held) => {
      reconcileSharedReferences(held);
      if (held.shared.size > 0) {
        return run.notReady(reportSharedReference(run, held), 409);
      }
      const admissionProblem = ADMISSION_BY_ACTION[run.action](held);
      if (admissionProblem !== null) {
        reportCandidateProblems(run, run.candidates, admissionProblem.reason);
        return run.notReady(admissionProblem.message, 409);
      }
      const providerRefusal = budgetRefusal(
        run,
        loaded,
        "before_provider_read",
        held.alreadyReturned,
      );
      if (providerRefusal !== null) return providerRefusal;
      const readiness = await run.prepare(
        run.candidates,
        held.claim,
        held.alreadyReturned,
      );
      if (readiness.kind === "not_ready") {
        return run.notReady(
          await reportReadinessFailure(run, run.candidates, readiness, held),
          readiness.reads.some(
            ({ evidence }) =>
              evidence.status === "unavailable" &&
              evidence.reason === "not_configured",
          )
            ? 503
            : 502,
        );
      }
      return await run.ready(readiness.candidates, held);
    },
  });
};
