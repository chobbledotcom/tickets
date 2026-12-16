import { isInverseOf } from "#shared/ledger/reverse.ts";
/** Decide which ledger groups an observed provider refund can reverse. */

import { attendeeAccount, WORLD } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import {
  bookingEventGroup,
  mapRefund,
  refundEventGroup,
} from "#accounting/mappers.ts";
import { transfersByAccounts } from "#accounting/queries.ts";
import { balanceEventGroup } from "#db/attendees/balance.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { requiredMapValue } from "#fp";
import { accountKey } from "#shared/ledger/account.ts";
import { legMatches } from "#shared/ledger/legs.ts";
import { balanceOf } from "#shared/ledger/project.ts";
import type { Transfer, TransferInput } from "#shared/ledger/types.ts";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  readTaxAssessments,
  type StoredTaxAssessment,
  taxAssessmentGuard,
  taxRefundStatements,
} from "#shared/tax/store.ts";
import {
  type RefundLedgerResult,
  type RefundReferences,
  referenceIndexesOutside,
  refundLedgerResult,
} from "./result.ts";

export type ComputedRefund = {
  readonly groups: TransferInput[][];
  readonly postFailureResult: RefundLedgerResult;
  readonly statements: SqlStatement[];
  readonly result: RefundLedgerResult;
};

const computedRefund = (
  groups: TransferInput[][],
  result: RefundLedgerResult,
  postFailureResult: RefundLedgerResult = result,
  statements: SqlStatement[] = [],
): ComputedRefund => ({ groups, postFailureResult, result, statements });

export type RefundPlanInput = {
  readonly attendeeId: number;
  readonly memo?: string;
  readonly references: RefundReferences;
};

/** Whether a ledger leg belongs to a posted refund. The proof generator reads
 * it to tell a group's original legs from the reversal already in the ledger. */
export const isRefundLeg = (kind: string | undefined): boolean =>
  kind?.startsWith("refund_") ?? false;

const isProviderPaymentLeg = legMatches({ from: WORLD, kind: KIND.payment });

const isOperatorMoneyLeg = (leg: Transfer): boolean =>
  leg.kind === KIND.adjustment || leg.kind?.startsWith("manual_") === true;

/** One booking order and its tax corrections, the unit the refund guards
 *  decide on. Exported for the proof generator, which rebuilds the same
 *  groups from its fixture legs. */
export type AccountRefundGroup = {
  readonly eventGroup: string;
  readonly legs: Transfer[];
};

/** A group containing provider cash and nothing else. */
const isPaymentOnlyGroup = (group: AccountRefundGroup): boolean =>
  group.legs.every(isProviderPaymentLeg);

/** Each booking and its tax corrections form one obligation for refund guards. */
export const accountRefundGroups = (
  legs: Transfer[],
  assessments: readonly StoredTaxAssessment[] = [],
): AccountRefundGroup[] => {
  const bookings = new Map(
    assessments.map(({ eventGroup, bookingGroup }) => [
      eventGroup,
      bookingGroup,
    ]),
  );
  return [
    ...Map.groupBy(
      legs.filter((leg) => !isRefundLeg(leg.kind)),
      (leg) => bookings.get(leg.eventGroup) ?? leg.eventGroup,
    ),
  ].map(([eventGroup, legs]) => ({ eventGroup, legs }));
};

/** Whether every original order group contains only provider cash. */
export const isPaymentOnlyAccount = (legs: Transfer[]): boolean => {
  const groups = accountRefundGroups(legs);
  return groups.length > 0 && groups.every(isPaymentOnlyGroup);
};

type ReferencePlacement = {
  readonly eventGroups: readonly string[];
  readonly index: string;
  readonly named: boolean;
};

const referencePlacements = (
  references: RefundReferences,
): Promise<ReferencePlacement[]> =>
  Promise.all(
    references.map(async (reference) => ({
      eventGroups: (
        await Promise.all(
          reference.sessionIds.map((sessionId) =>
            Promise.all([
              bookingEventGroup(sessionId),
              balanceEventGroup(sessionId),
            ]),
          ),
        )
      ).flat(),
      index: reference.index,
      named: reference.sessionIds.length > 0,
    })),
  );

/** Whether any leg of the group matches the predicate. */
const hasLeg =
  (isLeg: (leg: Transfer) => boolean) =>
  (group: AccountRefundGroup): boolean =>
    group.legs.some(isLeg);

const hasProviderPayment = hasLeg(isProviderPaymentLeg);

const hasOperatorMoney = hasLeg(isOperatorMoneyLeg);

type ReturnedGroups = {
  readonly groups: AccountRefundGroup[];
  readonly kind: "subset" | "whole_account";
  readonly placements: readonly ReferencePlacement[];
  readonly unplaced: ReadonlySet<string>;
};

/** Place returned references onto the provider-funded groups they name. */
const returnedRefundGroups = async (
  groups: AccountRefundGroup[],
  references: RefundReferences,
): Promise<ReturnedGroups> => {
  const providerGroups = new Set(
    groups.filter(hasProviderPayment).map(({ eventGroup }) => eventGroup),
  );
  const placements = (await referencePlacements(references)).map(
    (placement) => ({
      ...placement,
      eventGroups: placement.eventGroups.filter((eventGroup) =>
        providerGroups.has(eventGroup),
      ),
    }),
  );
  const returned = new Set(
    placements.flatMap(({ eventGroups }) => eventGroups),
  );
  const cameBack = (group: AccountRefundGroup): boolean =>
    returned.has(group.eventGroup);
  const namedUnplaced = placements.filter(
    ({ eventGroups, named }) => named && eventGroups.length === 0,
  );
  const unnamed = groups.filter(
    (group) => hasProviderPayment(group) && !cameBack(group),
  );
  const legacyCount = placements.filter(({ named }) => !named).length;
  if (unnamed.length === legacyCount) {
    return {
      groups,
      kind: "whole_account",
      placements,
      unplaced: new Set(namedUnplaced.map(({ index }) => index)),
    };
  }
  return {
    groups: groups.filter(cameBack),
    kind: "subset",
    placements,
    unplaced: new Set([
      ...namedUnplaced.map(({ index }) => index),
      ...placements.filter(({ named }) => !named).map(({ index }) => index),
    ]),
  };
};

type ReversalGroups = {
  readonly alreadyRecorded: AccountRefundGroup[];
  readonly toRecord: AccountRefundGroup[];
};

/** Separate durable reversals from the groups whose reversal still must land. */
const reversalGroups = async (
  legs: Transfer[],
  groups: AccountRefundGroup[],
): Promise<ReversalGroups> => {
  const reversed = Map.groupBy(
    legs.filter((leg) => isRefundLeg(leg.kind)),
    (leg) => leg.eventGroup,
  );
  const checked = await Promise.all(
    groups.map(async (group) => {
      const physical = await Promise.all(
        [...Map.groupBy(group.legs, (leg) => leg.eventGroup)].map(
          async ([eventGroup, originals]) => {
            const reversals =
              reversed.get(await refundEventGroup(eventGroup)) ?? [];
            return originals.every((original) =>
              reversals.some(
                (reversal) =>
                  reversal.reversesGroup === eventGroup &&
                  isInverseOf(reversal, original),
              ),
            )
              ? []
              : originals;
          },
        ),
      );
      return { original: group, pending: { ...group, legs: physical.flat() } };
    }),
  );
  return {
    alreadyRecorded: checked.flatMap(({ original, pending }) =>
      pending.legs.length === 0 ? [original] : [],
    ),
    toRecord: checked.flatMap(({ pending }) =>
      pending.legs.length > 0 ? [pending] : [],
    ),
  };
};

type PlacementMatch = (
  eventGroups: readonly string[],
  groupIds: ReadonlySet<string>,
) => boolean;

const indexesMatchingGroups =
  (matches: PlacementMatch) =>
  (
    placements: readonly ReferencePlacement[],
    groups: readonly AccountRefundGroup[],
  ): ReadonlySet<string> => {
    const ids = new Set(groups.map(({ eventGroup }) => eventGroup));
    return new Set(
      placements
        .filter(({ eventGroups }) => matches(eventGroups, ids))
        .map(({ index }) => index),
    );
  };

const indexesNamedByGroups = indexesMatchingGroups((eventGroups, groupIds) =>
  eventGroups.some((eventGroup) => groupIds.has(eventGroup)),
);

const indexesWhollyInGroups = indexesMatchingGroups(
  (eventGroups, groupIds) =>
    eventGroups.length > 0 &&
    eventGroups.every((eventGroup) => groupIds.has(eventGroup)),
);

/** The boolean facts one account refund group carries. Exported for the
 *  proof generator, which derives the same facts from its fixture legs. */
export type RefundGroupFacts = {
  readonly hasOperatorMoney: boolean;
  readonly hasProviderPayment: boolean;
  readonly paymentOnly: boolean;
  readonly settled: boolean;
};

/** The production facts of one group: provider cash, operator money, and
 *  whether it is payment-only or settled. */
export const refundGroupFacts = (
  account: ReturnType<typeof attendeeAccount>,
  group: AccountRefundGroup,
): RefundGroupFacts => ({
  hasOperatorMoney: hasOperatorMoney(group),
  hasProviderPayment: hasProviderPayment(group),
  paymentOnly: isPaymentOnlyGroup(group),
  settled: balanceOf(account)(group.legs) === 0,
});

const canReverseReturnedGroup = (facts: RefundGroupFacts): boolean =>
  facts.hasProviderPayment &&
  !facts.hasOperatorMoney &&
  (facts.paymentOnly || facts.settled);

const hasUnsettledObligation = (facts: RefundGroupFacts): boolean =>
  facts.hasProviderPayment && !facts.paymentOnly && !facts.settled;

const computeAttendeeRefundFromLegs = async (
  input: RefundPlanInput,
  legs: Transfer[],
  assessments: readonly StoredTaxAssessment[],
): Promise<ComputedRefund> => {
  const { attendeeId, memo, references } = input;
  const account = attendeeAccount(attendeeId);
  const groups = accountRefundGroups(legs, assessments);
  const returned = await returnedRefundGroups(groups, references);
  const factsFor = (group: AccountRefundGroup): RefundGroupFacts =>
    refundGroupFacts(account, group);
  const reversesWholeAccount =
    returned.kind === "whole_account" &&
    !groups.some(hasOperatorMoney) &&
    (isPaymentOnlyAccount(legs) || balanceOf(account)(legs) === 0);
  const reviewGroups = reversesWholeAccount
    ? []
    : returned.groups.filter((group) =>
        hasUnsettledObligation(factsFor(group)),
      );
  const eligible = reversesWholeAccount
    ? returned.groups
    : returned.groups.filter((group) =>
        canReverseReturnedGroup(factsFor(group)),
      );
  const reviewReferenceIndexes = indexesNamedByGroups(
    returned.placements,
    reviewGroups,
  );
  const recorded = reversesWholeAccount
    ? referenceIndexesOutside(references, returned.unplaced)
    : indexesWhollyInGroups(returned.placements, eligible);
  const result = refundLedgerResult(
    references,
    recorded,
    reviewReferenceIndexes,
  );
  const { alreadyRecorded, toRecord } = await reversalGroups(legs, eligible);
  const postFailureResult = refundLedgerResult(
    references,
    indexesWhollyInGroups(returned.placements, alreadyRecorded),
    reviewReferenceIndexes,
  );
  const latest = new Map(
    assessments.map((assessment) => [assessment.bookingGroup, assessment]),
  );
  const eligibleIds = new Set(eligible.map(({ eventGroup }) => eventGroup));
  const occurredAt = nowIso();
  const refundStatements = await taxRefundStatements(
    [...latest.values()].filter(({ bookingGroup }) =>
      eligibleIds.has(bookingGroup),
    ),
    occurredAt,
  );
  // Also fence an empty snapshot: a legacy booking can gain its first assessment.
  const statements =
    toRecord.length > 0 || refundStatements.length > 0
      ? [
          taxAssessmentGuard(
            sql`(SELECT COUNT(*) FROM booking_tax_assessments WHERE attendee_id = ${attendeeId}) = ${assessments.length}`,
          ),
          ...refundStatements,
        ]
      : refundStatements;
  return computedRefund(
    await Promise.all(
      toRecord.flatMap((order) =>
        [...Map.groupBy(order.legs, (leg) => leg.eventGroup).values()].map(
          (orderLegs) => mapRefund({ memo, occurredAt, orderLegs }),
        ),
      ),
    ),
    result,
    postFailureResult,
    statements,
  );
};

/** Compute exact reversals for every attendee after one shared ledger read. */
export const computeAttendeeRefunds = async (
  inputs: readonly RefundPlanInput[],
): Promise<ComputedRefund[]> => {
  // A reassessment committed after this read must fail the refund's revision fence.
  const assessments = await readTaxAssessments(
    inputs.map(({ attendeeId }) => attendeeId),
  );
  const accounts = inputs.map(({ attendeeId }) => attendeeAccount(attendeeId));
  const transfers = await transfersByAccounts(accounts);
  return await Promise.all(
    inputs.map((input) => {
      const account = attendeeAccount(input.attendeeId);
      const legs = requiredMapValue(transfers, accountKey(account));
      return computeAttendeeRefundFromLegs(
        input,
        legs,
        assessments.filter(({ attendeeId }) => attendeeId === input.attendeeId),
      );
    }),
  );
};

/** Compute the exact reversals and reference outcomes without posting them. */
export const computeAttendeeRefund = async (
  input: RefundPlanInput,
): Promise<ComputedRefund> =>
  requireValue(
    (await computeAttendeeRefunds([input]))[0],
    `Refund ledger omitted attendee ${input.attendeeId}`,
  );
