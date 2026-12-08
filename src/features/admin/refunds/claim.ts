import {
  type ClaimResult,
  claimAttendeeRows,
  type LoadedRefundAttendee,
  paymentReferenceRepresentations,
  type RefundClaimAdmission,
} from "#db/payment-claim/take.ts";
import { type RowSettlement, settleAttendeeRows } from "#db/payment-claim.ts";
import { requiredMapValue } from "#fp";
import { heldPaymentRows } from "#payment/claim.ts";
import type { PaymentReviewReason } from "#payment/review.ts";
import type {
  PaymentReviewChange,
  PaymentRowSettlement,
} from "#payment/row-transitions.ts";
import { requireValue } from "#shared/required-value.ts";
import { withSubrequestReserve } from "#shared/subrequest-budget.ts";
import { REFUND_SETTLEMENT_SUBREQUEST_RESERVE } from "./budget.ts";
import { reportRefundProblem } from "./report.ts";

/** Taking and letting go of the hold on an attendee's payment rows. Injected
 *  so the tally and ordering rules can be tested without a database. */
export type RowClaim = {
  claim: (
    attendees: readonly LoadedRefundAttendee[],
    admit?: RefundClaimAdmission,
  ) => Promise<ClaimResult>;
  settle: (settlement: RowSettlement) => Promise<void>;
};

/** What a run learnt about the attendees it held. */
export type RunFindings = {
  /** Rows whose returned money the books have not caught up with. */
  unrecorded: Map<number, readonly string[]>;
  /** Review decisions to apply as these exact rows are released. */
  reviews: Map<string, PaymentReviewChange>;
  /** Rows whose returned money this run did record in the books. */
  recorded: Set<string>;
};

/** Why a run cannot take the complete set it loaded. */
export type RefundRunBlock =
  | { kind: "claim_held" }
  | { kind: "payment_set_changed" }
  | { kind: "too_many_reference_holders" };

/** The exact checking fence provider preparation must still own. */
export type HeldRefundClaim = Pick<
  Extract<ClaimResult, { kind: "claimed" }>,
  "commandId" | "held" | "heldSince" | "phases"
>;

/** The facts protected by one complete attendee-row claim. */
export interface HeldRefundWork {
  readonly alreadyReturned: ReadonlySet<string>;
  readonly claim: HeldRefundClaim;
  readonly findings: RunFindings;
  readonly reviews: ReadonlyMap<string, PaymentReviewReason>;
  readonly shared: Extract<ClaimResult, { kind: "claimed" }>["shared"];
  readonly unrecorded: ReadonlyMap<number, readonly string[]>;
}

export const durableRowClaim: RowClaim = {
  claim: claimAttendeeRows,
  settle: settleAttendeeRows,
};

type SettlementResult =
  | { readonly kind: "settled" }
  | { readonly error: unknown; readonly kind: "failed" };

/** Settle held rows. A successful run is not complete until this write lands. */
const settleHold = async (
  rowClaim: RowClaim,
  settlement: RowSettlement,
  listingId: number,
): Promise<SettlementResult> => {
  if (settlement.rows.size === 0) return { kind: "settled" };
  try {
    await rowClaim.settle(settlement);
    return { kind: "settled" };
  } catch (error) {
    reportRefundProblem({ error, kind: "claim_settlement" }, listingId);
    return { error, kind: "failed" };
  }
};

const booksChange = (
  findings: RunFindings,
  unrecorded: ReadonlySet<string>,
  sessionId: string,
): PaymentRowSettlement["books"] => {
  const missed = unrecorded.has(sessionId);
  const recorded = findings.recorded.has(sessionId);
  if (missed && recorded) {
    throw new Error("Refund row had contradictory recording results");
  }
  return missed ? "unrecorded" : recorded ? "recorded" : undefined;
};

type SettlementEntry = readonly [string, PaymentRowSettlement];

const settlementEntry = (
  sessionId: string,
  unrecorded: ReadonlySet<string>,
  findings: RunFindings,
  claim: Extract<ClaimResult, { kind: "claimed" }>,
): SettlementEntry => {
  const books = booksChange(findings, unrecorded, sessionId);
  const review = findings.reviews.get(sessionId);
  return [
    sessionId,
    {
      ...(books === undefined ? {} : { books }),
      phase: requiredMapValue(claim.phases, sessionId),
      ...(review === undefined ? {} : { review }),
    },
  ];
};

const settlementRows = (
  claim: Extract<ClaimResult, { kind: "claimed" }>,
  findings: RunFindings,
): ReadonlyMap<string, PaymentRowSettlement> => {
  const unrecorded = new Set([...findings.unrecorded.values()].flat());
  return new Map(
    heldPaymentRows(claim.held).map(({ sessionId }) =>
      settlementEntry(sessionId, unrecorded, findings, claim),
    ),
  );
};

/** Treat every authoritative returned marker as unposted until ledger work
 * proves otherwise. This is the safe starting fact for every exit path. */
const initialUnrecorded = (
  attendees: readonly LoadedRefundAttendee[],
  claim: Extract<ClaimResult, { kind: "claimed" }>,
): Map<number, readonly string[]> => {
  const loaded = paymentReferenceRepresentations(attendees);
  const represented = new Map(
    [...loaded, ...[...claim.shared.values()].flat()].map((row) => [
      row.sessionId,
      row,
    ]),
  );
  const returned = [...represented.values()].filter(({ index }) =>
    claim.returned.has(index),
  );
  return new Map(
    [...Map.groupBy(returned, ({ attendeeId }) => attendeeId)].map(
      ([attendeeId, rows]) => [
        attendeeId,
        rows.map(({ sessionId }) => sessionId),
      ],
    ),
  );
};

const BLOCK_FOR_CLAIM = {
  blocked: "claim_held",
  changed: "payment_set_changed",
  too_many_reference_holders: "too_many_reference_holders",
} as const satisfies Record<
  Exclude<ClaimResult["kind"], "claimed" | "not_admitted">,
  RefundRunBlock["kind"]
>;

type WorkOutcome<TResult> =
  | { readonly ok: true; readonly value: TResult }
  | { readonly error: unknown; readonly ok: false };

const captureWorkOutcome = async <TResult>(
  work: () => Promise<TResult>,
): Promise<WorkOutcome<TResult>> => {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { error, ok: false };
  }
};

/** Hold every attendee this run will touch, do the work, then let go. */
export const underAttendeeClaim = async <TResult>(
  rowClaim: RowClaim,
  attendees: readonly LoadedRefundAttendee[],
  listingId: number,
  run: {
    blocked: (block: RefundRunBlock) => TResult;
    work: (heldWork: HeldRefundWork) => Promise<TResult>;
  } & (
    | {
        admit: RefundClaimAdmission;
        admissionRefused: () => TResult;
      }
    | { admit?: undefined; admissionRefused?: never }
  ),
): Promise<TResult> => {
  // Taking the hold can itself spend the request allowance. Keep the complete
  // settlement tail unavailable until the claim is known not to exist or its
  // later release is protected.
  const claim = await withSubrequestReserve(
    REFUND_SETTLEMENT_SUBREQUEST_RESERVE,
    () => rowClaim.claim(attendees, run.admit),
  );
  if (claim.kind === "not_admitted") {
    return requireValue(
      run.admissionRefused,
      "Refund claim refused without an admission gate",
    )();
  }
  if (claim.kind !== "claimed") {
    return run.blocked({ kind: BLOCK_FOR_CLAIM[claim.kind] });
  }
  const findings: RunFindings = {
    recorded: new Set(),
    reviews: new Map(),
    unrecorded: initialUnrecorded(attendees, claim),
  };
  const settle = (): Promise<SettlementResult> =>
    settleHold(
      rowClaim,
      {
        commandId: claim.commandId,
        heldSince: claim.heldSince,
        rows: settlementRows(claim, findings),
      },
      listingId,
    );
  const outcome = await captureWorkOutcome(() =>
    withSubrequestReserve(REFUND_SETTLEMENT_SUBREQUEST_RESERVE, () =>
      run.work({
        alreadyReturned: claim.returned,
        claim: {
          commandId: claim.commandId,
          held: claim.held,
          heldSince: claim.heldSince,
          phases: claim.phases,
        },
        findings,
        reviews: claim.reviews,
        shared: claim.shared,
        unrecorded: claim.unrecorded,
      }),
    ),
  );
  if (!outcome.ok) {
    await settle();
    throw outcome.error;
  }
  const settlement = await settle();
  if (settlement.kind === "failed") throw settlement.error;
  return outcome.value;
};
