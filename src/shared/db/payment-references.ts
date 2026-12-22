/**
 * Provider payment references used by admin refunds.
 *
 * Stored references are owner-key encrypted: checkout/webhook code can write them
 * with the public key, and admin refund routes decrypt them only inside an
 * authenticated request.
 */

import { pageRows, projectPageRows, readPart } from "#db/fill-together.ts";
import { isAnchorSession } from "#db/payment-anchor/session.ts";
import {
  loadSelectedPaymentReferenceRows,
  MAX_REFUND_REFERENCES_PER_ATTENDEE,
  type PaymentReferenceRow,
  selectedPaymentReferenceRowsStatement,
} from "#db/payment-reference-rows.ts";
import {
  loadIndexedPaymentReference,
  matchingPaymentReferenceIndexes,
} from "#db/payment-reference-store.ts";
import { type RowsStatement, sql, sqlList, typedSql } from "#db/sql.ts";
import {
  identity,
  keepAndTake,
  mapBy,
  mapSequential,
  requiredMapValue,
} from "#fp";
import { CLAIM_MIRROR } from "#payment/admit-move.ts";
import type {
  PaymentReference,
  TaggedPaymentReference,
  UntaggedPaymentReference,
} from "#payment/provider-reference.ts";
import { type RefundState, refundStateOf } from "#payment/refund-state.ts";
import { mapGroupedRows } from "#shared/fp-records.ts";

export type RefundPaymentReferenceSource = {
  id: number;
  payment_id: string;
};

/** The decrypted current PII identity supplied at refund admission. Naming it
 * differently keeps raw attendee rows from satisfying this boundary. */
export type RefundPaymentReferenceOwner = {
  readonly currentPaymentId: string;
  readonly id: number;
};

type RefundPaymentReferenceFacts = {
  /** The rows carrying this charge that a refund run is still holding. A run
   *  that completed its refund but lost the release write leaves its hold.
   *  Nothing else in the system removes a hold. */
  readonly heldRowSessionIds: readonly string[];
  /** The blind one-way index of this reference, carried from the read so no
   *  later step has to hash it again. */
  readonly index: string;
  /** Blind identities that can be an older or newer spelling of this same
   *  provider charge. Known providers with the same raw id stay distinct. */
  readonly matchingIndexes: readonly string[];
  readonly refundState: RefundState;
  /** Every indexed payment row carrying this charge, anchors included. */
  readonly rowSessionIds: readonly [string, ...string[]];
  /** Non-legacy sessions ordered by processing time, then session ID. */
  readonly sessionIds: readonly string[];
};

export type RefundPaymentReference =
  | (RefundPaymentReferenceFacts & TaggedPaymentReference)
  | (RefundPaymentReferenceFacts & UntaggedPaymentReference);

/** A provider-tagged identity admitted to automatic refund work. */
export type TaggedRefundPaymentReference = Extract<
  RefundPaymentReference,
  { kind: "tagged" }
>;

/** Why historical rows prevent a complete, provider-tagged reference set. */
export type RefundReferenceProblemKind =
  | "legacy_unindexed"
  | "provider_unknown"
  | "too_many_references";

export type RefundReferenceProblem = {
  readonly [Kind in RefundReferenceProblemKind]: { readonly kind: Kind };
}[RefundReferenceProblemKind];

/** One attendee's complete refundable identities, or proof that old rows make
 * the set incomplete. Callers must not receive the visible subset in the latter
 * case. */
export type RefundPaymentReferenceSet =
  | {
      readonly kind: "complete";
      readonly references: TaggedRefundPaymentReference[];
    }
  | RefundReferenceProblem;

export type ReferenceOwner<Reference> = {
  readonly references: readonly Reference[];
};

/** Keep the final loaded facts for each stable payment identity. */
export const paymentReferencesByIndex = <
  Reference extends { readonly index: string },
>(
  owners: readonly ReferenceOwner<Reference>[],
): ReadonlyMap<string, Reference> =>
  mapBy(
    "index",
    identity<Reference>,
  )(owners.flatMap(({ references }) => references));

type PaymentReferenceAttendeeRow = {
  attendee_id: number;
};

const attendeeIdSet = (
  rows: readonly PaymentReferenceAttendeeRow[],
): Set<number> => new Set(rows.map((row) => Number(row.attendee_id)));

type ReferenceProgress = {
  heldRowSessionIds: string[];
  index: string;
  payment: PaymentReference;
  refunded: boolean;
  rowSessionIds: [string, ...string[]];
  sessionIds: string[];
};

type LoadedReferenceRow = {
  attendeeId: number;
  index: string;
  payment: PaymentReference;
  row: PaymentReferenceRow;
};

const attendeeIdsOf = (
  attendees: readonly { readonly id: number }[],
): number[] => attendees.map((attendee) => attendee.id);

const realSessionIds = (row: PaymentReferenceRow): string[] =>
  isAnchorSession(row.payment_session_id) ? [] : [row.payment_session_id];

const heldRowSessionIds = (row: PaymentReferenceRow): string[] =>
  row.protected_state === CLAIM_MIRROR ? [row.payment_session_id] : [];

const foldReferenceGroup = (
  index: string,
  first: LoadedReferenceRow,
  group: LoadedReferenceRow[],
): ReferenceProgress => ({
  heldRowSessionIds: group.flatMap(({ row }) => heldRowSessionIds(row)),
  index,
  payment: first.payment,
  refunded: group.some(({ row }) => row.refund_state_name === "completed"),
  rowSessionIds: [
    first.row.payment_session_id,
    ...group.slice(1).map(({ row }) => row.payment_session_id),
  ],
  sessionIds: group.flatMap(({ row }) => realSessionIds(row)),
});

const foldReferenceRows = (
  rows: readonly LoadedReferenceRow[],
): ReferenceProgress[] =>
  mapGroupedRows(rows, (entry) => entry.index, foldReferenceGroup);

const asRefundReferences = async (
  references: readonly ReferenceProgress[],
): Promise<RefundPaymentReference[]> =>
  await Promise.all(
    references.map(async (data) => ({
      ...data.payment,
      heldRowSessionIds: data.heldRowSessionIds,
      index: data.index,
      matchingIndexes: await matchingPaymentReferenceIndexes(data.payment),
      // An anchor-only reference predates refund observation.
      refundState: refundStateOf({
        legacy: data.sessionIds.length === 0,
        refunded: data.refunded,
      }),
      rowSessionIds: data.rowSessionIds,
      sessionIds: data.sessionIds,
    })),
  );

const providersAreKnown = (
  references: readonly RefundPaymentReference[],
): references is TaggedRefundPaymentReference[] =>
  references.every((reference) => reference.kind === "tagged");

type RefundReferenceMap = Promise<Map<number, RefundPaymentReferenceSet>>;

/** Resolve refundable provider references from already-fetched payment rows. */
const resolveRefundPaymentReferences = async <
  Owner extends RefundPaymentReferenceOwner,
>(
  attendees: readonly Owner[],
  rows: readonly PaymentReferenceRow[],
  privateKey: CryptoKey,
): RefundReferenceMap => {
  const incompleteAttendeeIds = attendeeIdSet(
    rows.filter((row) => Number(row.unindexed_history) === 1),
  );
  const oversizedAttendeeIds = attendeeIdSet(
    rows.filter(
      (row) =>
        Number(row.reference_number) > MAX_REFUND_REFERENCES_PER_ATTENDEE,
    ),
  );
  const eligibleRows = rows.filter(
    (row) =>
      !(
        Number(row.unindexed_history) === 1 ||
        incompleteAttendeeIds.has(Number(row.attendee_id)) ||
        oversizedAttendeeIds.has(Number(row.attendee_id))
      ),
  );
  const loadedRows = await mapSequential(
    async (row: PaymentReferenceRow): Promise<LoadedReferenceRow> => {
      const { index, payment } = await loadIndexedPaymentReference(
        row,
        privateKey,
      );
      return { attendeeId: Number(row.attendee_id), index, payment, row };
    },
  )(eligibleRows);
  const rowsByAttendee = Map.groupBy(loadedRows, (entry) => entry.attendeeId);
  /** The complete refund set or old-history refusal of one attendee. */
  const referenceSetOf = async (
    attendee: Owner,
  ): Promise<RefundPaymentReferenceSet> => {
    if (oversizedAttendeeIds.has(attendee.id)) {
      return { kind: "too_many_references" };
    }
    if (incompleteAttendeeIds.has(attendee.id)) {
      return { kind: "legacy_unindexed" };
    }
    const references = await asRefundReferences(
      foldReferenceRows(rowsByAttendee.get(attendee.id) ?? []),
    );
    if (
      attendee.currentPaymentId !== "" &&
      !references.some(
        (reference) => reference.reference === attendee.currentPaymentId,
      )
    ) {
      return { kind: "legacy_unindexed" };
    }
    if (!providersAreKnown(references)) {
      return { kind: "provider_unknown" };
    }
    return { kind: "complete", references };
  };
  return new Map(
    await Promise.all(
      attendees.map(
        async (attendee) =>
          [attendee.id, await referenceSetOf(attendee)] as const,
      ),
    ),
  );
};

/**
 * Refundable provider references for each attendee. New processed_payments rows
 * carry per-session provider-tagged references. Indexed-but-untagged history
 * and unindexed historical rows remain unavailable to automatic money work.
 */
export const getRefundPaymentReferences = async <
  Owner extends RefundPaymentReferenceOwner,
>(
  attendees: readonly Owner[],
  privateKey: CryptoKey,
): RefundReferenceMap => {
  if (attendees.length === 0) return new Map();
  const rows = await loadSelectedPaymentReferenceRows(attendeeIdsOf(attendees));
  return resolveRefundPaymentReferences(attendees, rows, privateKey);
};

/** Keep the references sealed until the customer and the action are known. */
export const customerPaymentRowsPart = (id: number) =>
  pageRows(selectedPaymentReferenceRowsStatement([id]));

export const openCustomerReferences = async (
  attendee: RefundPaymentReferenceSource,
  rows: readonly PaymentReferenceRow[],
  privateKey: CryptoKey,
): Promise<RefundPaymentReferenceSet> => {
  const payments = await resolveRefundPaymentReferences(
    [{ currentPaymentId: attendee.payment_id, id: attendee.id }],
    rows,
    privateKey,
  );
  return requiredMapValue(payments, attendee.id);
};

/** The complete refund set or old-history refusal for one attendee. */
export const getRefundPaymentReferencesForAttendee = async <
  Owner extends RefundPaymentReferenceOwner,
>(
  attendee: Owner,
  privateKey: CryptoKey,
): Promise<RefundPaymentReferenceSet> =>
  requiredMapValue(
    await getRefundPaymentReferences([attendee], privateKey),
    attendee.id,
  );

/**
 * Whether a refund run is still holding any of these charges' rows.
 *
 * Its hold blocks deleting or merging the attendee, and only another run can
 * clear it. A held attendee is unfinished work even when all money is back.
 */
export const underRefundClaim = (
  references: readonly RefundPaymentReference[],
): boolean =>
  references.some((reference) => reference.heldRowSessionIds.length > 0);

export const stillWithTheProvider = (
  references: readonly RefundPaymentReference[],
): boolean => {
  const cameBack = references.some(
    (reference) => reference.refundState === "completed",
  );
  return references.some(
    (reference) =>
      reference.refundState === "none" ||
      (cameBack && reference.refundState === "unknown"),
  );
};

/** Check the indexed rows without a second read of encrypted payment data. */
export const paymentReferenceIdsPart = (
  attendees: readonly RefundPaymentReferenceSource[],
) => {
  const ids = attendeeIdsOf(attendees);
  const statement = ids.length
    ? typedSql<RowsStatement<PaymentReferenceAttendeeRow>>(
        sql`SELECT DISTINCT attendee_id FROM processed_payments
            WHERE attendee_id IN (${sqlList(ids)})
              AND payment_reference != ''
              AND payment_reference_index != ''`,
      )
    : null;
  return projectPageRows(statement, (rows) => {
    const piiIds = keepAndTake(
      (attendee: RefundPaymentReferenceSource) => attendee.payment_id !== "",
      (attendee) => attendee.id,
    )(attendees);
    return new Set([...piiIds, ...rows.map((row) => Number(row.attendee_id))]);
  });
};

export const getAttendeeIdsWithPaymentReference = (
  attendees: readonly RefundPaymentReferenceSource[],
): Promise<Set<number>> => readPart(paymentReferenceIdsPart(attendees));

export const hasAnyPaymentReference = async (
  attendee: RefundPaymentReferenceSource,
): Promise<boolean> =>
  (await getAttendeeIdsWithPaymentReference([attendee])).has(attendee.id);
