import { requiredMapValue } from "#fp";
import { reportRefundNotRecorded } from "#shared/invariant-errors.ts";
import { withDeferredErrorReports } from "#shared/logger.ts";
import {
  type RefundAuthorityReceipt,
  recordProviderRefunds,
  requestProviderRefund,
} from "#shared/provider-refunds.ts";
import { recordAttendeeRefundsBatch } from "#shared/refund-ledger/record.ts";
import type { CandidateRefund } from "./attempt.ts";
import {
  type AuthorityBearingReference,
  recordedRefundAuthorities,
} from "./authority.ts";
import { REFUND_BUDGET_MESSAGES, type RefundBudgetAudience } from "./budget.ts";
import type { RefundCandidate } from "./candidates.ts";
import { durableRowClaim, type RowClaim, type RunFindings } from "./claim.ts";
import { dispatchRefundBatch } from "./dispatch.ts";
import {
  applyRefundLedgerFindings,
  rememberFailedRefundLedger,
} from "./ledger-findings.ts";
import {
  prepareRefundReadiness,
  type ReadyRefundCandidate,
} from "./readiness.ts";
import { runRefundReadiness } from "./readiness-run.ts";
import { reportRefundProblem } from "./report.ts";
import { rememberCandidateFindings } from "./result-findings.ts";
import type { RefundOutcome } from "./waves.ts";

type RecordRefunds = typeof recordAttendeeRefundsBatch;
type TaggedRefundReference =
  ReadyRefundCandidate["references"][number]["reference"];

export type RefundCounts = {
  refundedCount: number;
  /** The provider accepted the refund but has not proved it completed. */
  pendingCount: number;
  failedCount: number;
  /** The money went back and the ledger cannot record it. */
  notRecordedCount: number;
};

/** A batch either ran and has per-attendee tallies, or never started because
 *  another live refund owns part of its complete set. */
export type RefundBatchResult =
  | { kind: "blocked" }
  | { counts: RefundCounts; kind: "finished" }
  | {
      counts: RefundCounts;
      kind: "not_ready";
      message: string;
      status: 409 | 502 | 503;
    };

const noRefunds = (failedCount = 0): RefundCounts => ({
  failedCount,
  notRecordedCount: 0,
  pendingCount: 0,
  refundedCount: 0,
});

const finished = (counts: RefundCounts): RefundBatchResult => ({
  counts,
  kind: "finished",
});

const notReady = (
  counts: RefundCounts,
  message: string,
  status: 409 | 502 | 503,
): RefundBatchResult => ({
  counts,
  kind: "not_ready",
  message,
  status,
});

const logBulkRefundProblem = (
  outcome: Extract<RefundOutcome, "failed">,
  candidate: ReadyRefundCandidate,
  listingId: number,
): void => {
  reportRefundProblem(
    {
      attendeeId: candidate.attendee.id,
      kind: "batch_outcome",
      outcome,
      paymentCount: candidate.references.length,
    },
    listingId,
  );
};

/** An attendee's charges that came back, and whether that was all of them. */
type LedgerPosting = {
  readonly authorities: readonly AuthorityBearingReference<TaggedRefundReference>[];
  readonly attendeeId: number;
  readonly references: readonly TaggedRefundReference[];
  readonly whole: boolean;
};

const toPosting = ({
  candidate,
  outcome,
  returned,
}: CandidateRefund): LedgerPosting[] =>
  // Record whatever came back, even when a sibling charge did not.
  returned.length > 0
    ? [
        {
          attendeeId: candidate.attendee.id,
          authorities: returned,
          references: returned.map(({ reference }) => reference),
          whole: outcome === "refunded",
        },
      ]
    : [];

const recordOrRememberFailure = async (
  record: RecordRefunds,
  postings: readonly LedgerPosting[],
  findings: RunFindings,
): Promise<Awaited<ReturnType<RecordRefunds>>> => {
  try {
    return await record(postings);
  } catch (error) {
    for (const { attendeeId, references } of postings) {
      rememberFailedRefundLedger(findings, attendeeId, references);
    }
    throw error;
  }
};

type PostingOutcome = {
  readonly authorities: RefundAuthorityReceipt[];
  readonly notRecorded: boolean;
  readonly refunded: boolean;
};

const applyPostingResult = (
  posting: LedgerPosting,
  results: Awaited<ReturnType<RecordRefunds>>,
  findings: RunFindings,
  listingId: number,
): PostingOutcome => {
  const { attendeeId, authorities, references, whole } = posting;
  const result = requiredMapValue(results, attendeeId);
  const applied = applyRefundLedgerFindings(
    findings,
    attendeeId,
    references,
    result,
  );
  if (applied.hasUnrecorded) {
    reportRefundNotRecorded({ attendeeId, listingId });
  }
  return {
    authorities: recordedRefundAuthorities(authorities, result),
    notRecorded: applied.hasUnrecorded,
    refunded: !applied.hasUnrecorded && applied.allRecorded && whole,
  };
};

/** Post whatever came back for one wave, and retain any missed ledger write. */
const recordWave = async (
  record: RecordRefunds,
  postings: readonly LedgerPosting[],
  findings: RunFindings,
  listingId: number,
): Promise<{
  notRecordedCount: number;
  recordedAuthorities: RefundAuthorityReceipt[];
  refundedCount: number;
}> => {
  const results = await recordOrRememberFailure(record, postings, findings);
  const applied = postings.map((posting) =>
    applyPostingResult(posting, results, findings, listingId),
  );
  return {
    notRecordedCount: applied.filter((item) => item.notRecorded).length,
    recordedAuthorities: applied.flatMap((item) => item.authorities),
    refundedCount: applied.filter((item) => item.refunded).length,
  };
};

/** Boundaries a refund run crosses after its candidate list is loaded. */
export type RefundRunDependencies = {
  audience?: RefundBudgetAudience;
  claim?: RowClaim;
  prepare?: typeof prepareRefundReadiness;
  record?: RecordRefunds;
  recordAuthorities?: typeof recordProviderRefunds;
  request?: typeof requestProviderRefund;
};

export const processRefundBatch = async (
  candidates: RefundCandidate[],
  listingId: number,
  {
    audience = "bulk",
    claim: rowClaim = durableRowClaim,
    prepare = prepareRefundReadiness,
    record = recordAttendeeRefundsBatch,
    recordAuthorities = recordProviderRefunds,
    request = requestProviderRefund,
  }: RefundRunDependencies = {},
): Promise<RefundBatchResult> =>
  await withDeferredErrorReports(() =>
    runRefundReadiness<RefundBatchResult>({
      action: "refund",
      budgetAudience: audience,
      candidates,
      changedMessage:
        "The attendee or payment set changed while this refund was starting. Try again.",
      claim: rowClaim,
      listingId,
      notReady: (message, status) =>
        notReady(noRefunds(candidates.length), message, status),
      prepare,
      ready: async (readyCandidates, held) => {
        const dispatched = await dispatchRefundBatch(
          readyCandidates,
          listingId,
          held,
          request,
        );
        if (dispatched.kind === "budget_refused") {
          return notReady(
            noRefunds(candidates.length),
            REFUND_BUDGET_MESSAGES[audience],
            503,
          );
        }
        return finished(
          await recordDispatchedBatch(
            dispatched.waves,
            listingId,
            { record, recordAuthorities },
            held.findings,
          ),
        );
      },
      request,
    }),
  );

const recordDispatchedBatch = async (
  waves: readonly (readonly CandidateRefund[])[],
  listingId: number,
  writes: {
    record: RecordRefunds;
    recordAuthorities: typeof recordProviderRefunds;
  },
  findings: RunFindings,
): Promise<RefundCounts> => {
  const providerResults = waves.flat();
  for (const result of providerResults) {
    rememberCandidateFindings(findings, result);
    if (result.outcome === "failed") {
      logBulkRefundProblem(result.outcome, result.candidate, listingId);
    }
  }
  const postings = providerResults.flatMap(toPosting);
  const { notRecordedCount, recordedAuthorities, refundedCount } =
    await recordWave(writes.record, postings, findings, listingId);
  await writes.recordAuthorities(recordedAuthorities);
  return {
    failedCount: providerResults.filter(
      ({ outcome }) => outcome === "failed" || outcome === "withheld",
    ).length,
    notRecordedCount,
    pendingCount: providerResults.filter(({ outcome }) => outcome === "pending")
      .length,
    refundedCount,
  };
};
