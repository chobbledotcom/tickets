/**
 * Ledger and database persistence for service cost writes and adjustments.
 */

import { KIND } from "#accounting/kinds.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { postTransfersTx } from "#accounting/store.ts";
import { decrypt, encrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import { loadCostAmounts } from "#db/attendees/service-cost-legs.ts";
import {
  COST_REPLAY_MISMATCH,
  type CostEditResult,
  CostReplayMismatchError,
  LISTING_NOT_HELD,
  ListingNotHeldError,
  legacyCostParts,
  matchesStoredCostReplay,
  planServiceCostAdjustment,
  type RecordServiceCostInput,
  type ServiceCostPlan,
  type ServiceCostReceipt,
  type StoredCostReplay,
  serviceCostAccount,
  serviceCostReplayReceipt,
} from "#db/attendees/service-cost-rules.ts";
import { SERVICING_NOT_FOUND } from "#db/attendees/servicing-rules.ts";
import {
  insertedRowId,
  resultRows,
  type TxScope,
  withTransaction,
} from "#db/client.ts";
import { valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import type { TransferInput } from "#shared/ledger/types.ts";
import { nowIso } from "#shared/now.ts";

/** SQL probe that returns one row when `servicingId` holds `listingId`. */
const servicingHoldsListingSql = (
  servicingId: number,
  listingId: number,
): SqlStatement =>
  sql`SELECT 1 AS one
       FROM attendees AS attendee
       JOIN listing_attendees AS booking ON booking.attendee_id = attendee.id
      WHERE attendee.id = ${servicingId}
        AND attendee.kind = ${SERVICING_KIND}
        AND booking.listing_id = ${listingId}
      LIMIT 1`;

const assertCostTargetTx = async (
  tx: TxScope,
  input: RecordServiceCostInput,
): Promise<void> => {
  if (input.listingId === null) {
    const found = await tx.execute(
      sql`SELECT 1 AS one
            FROM attendees
           WHERE id = ${input.servicingId}
             AND kind = ${SERVICING_KIND}
           LIMIT 1`,
    );
    if (found.rows.length === 0) {
      throw new Error(SERVICING_NOT_FOUND);
    }
    return;
  }
  const held = await tx.execute(
    servicingHoldsListingSql(input.servicingId, input.listingId),
  );
  if (held.rows.length === 0) {
    throw new ListingNotHeldError(LISTING_NOT_HELD);
  }
};

const serviceCostTransfer = async ({
  leg,
  memo,
  occurredAt,
  parts,
}: ServiceCostPlan): Promise<TransferInput & { memo: EnvKeyEncrypted }> => ({
  ...leg,
  eventGroup: await eventGroup(parts),
  kind: KIND.serviceCost,
  memo: await encrypt(memo),
  occurredAt,
  reference: await legReference(parts),
});

type CostReplayRow = {
  transfer_id: number;
  reference: string;
  event_group: string;
  amount: number;
  listing_id: number | null;
} & (
  | {
      servicing_attendee_id: number;
      occurred_at: string;
      memo: EnvKeyEncrypted;
    }
  | { servicing_attendee_id: null; occurred_at: null; memo: null }
);

/** Only a legacy group proves a raw match. A digest can itself be a key. */
const matchesLegacyGroup = async (
  stored: CostReplayRow,
  reference: string | undefined,
): Promise<boolean> => {
  if (stored.servicing_attendee_id === null) {
    throw new CostReplayMismatchError(COST_REPLAY_MISMATCH);
  }
  const parts = legacyCostParts({
    amount: stored.amount,
    listingId: stored.listing_id,
    occurredAt: stored.occurred_at,
    reference,
    servicingId: stored.servicing_attendee_id,
  });
  return stored.event_group === (await eventGroup(parts));
};

/** A raw key and its digest can both exist as independent legacy requests. */
const findCostRequestOrNull = async (
  tx: TxScope,
  transfer: TransferInput,
  legacyReference: string,
  requestKey: string | undefined,
): Promise<CostReplayRow | null> => {
  const result = await tx.execute(
    sql`SELECT transfer.id AS transfer_id, transfer.amount, transfer.reference, transfer.event_group,
            cost.servicing_attendee_id, cost.listing_id, cost.memo, cost.occurred_at
       FROM transfers AS transfer
       LEFT JOIN service_costs AS cost ON cost.transfer_id = transfer.id
      WHERE transfer.reference IN (${transfer.reference}, ${legacyReference})`,
  );
  const rows = resultRows<CostReplayRow>(result);
  const keyed = rows.find((row) => row.reference === transfer.reference);
  if (keyed?.event_group === transfer.eventGroup) return keyed;
  const legacy = rows.find((row) => row.reference === legacyReference);
  if (legacy && (await matchesLegacyGroup(legacy, requestKey))) return legacy;
  if (keyed) throw new CostReplayMismatchError(COST_REPLAY_MISMATCH);
  return null;
};

/** A deleted event leaves a transfer but no cost. */
const costReplayOrNull = async (
  tx: TxScope,
  input: RecordServiceCostInput,
  transfer: TransferInput,
  legacyReference: string,
): Promise<ServiceCostReceipt | null> => {
  const stored = await findCostRequestOrNull(
    tx,
    transfer,
    legacyReference,
    input.reference,
  );
  if (!stored) return null;
  const replay: StoredCostReplay = {
    amount: stored.amount,
    listingId: stored.listing_id,
    memo: stored.memo === null ? null : await decrypt(stored.memo),
    occurredAt: stored.occurred_at,
    servicingId: stored.servicing_attendee_id,
    transferId: stored.transfer_id,
  };
  // A legacy implicit key covers every note for this amount on this day.
  if (
    stored.reference === legacyReference &&
    input.reference === undefined &&
    replay.memo !== input.memo
  )
    return null;
  if (!matchesStoredCostReplay(replay, input)) {
    throw new CostReplayMismatchError(COST_REPLAY_MISMATCH);
  }
  const amountFor = await loadCostAmounts([transfer.source], tx);
  return serviceCostReplayReceipt(replay, amountFor);
};

/** Post a service cost transfer and its `service_costs` row atomically. */
export const postServiceCostRecord = async (
  input: RecordServiceCostInput,
  plan: ServiceCostPlan,
): Promise<ServiceCostReceipt> => {
  const transfer = await serviceCostTransfer(plan);
  const legacyReference =
    input.reference ?? (await legReference(legacyCostParts(input)));
  return withTransaction<ServiceCostReceipt>(async (tx) => {
    const prior = await costReplayOrNull(tx, input, transfer, legacyReference);
    if (prior !== null) return prior;
    await assertCostTargetTx(tx, input);
    await postTransfersTx(tx, [transfer]);
    const posted = from(tables.transfers).where({
      reference: transfer.reference,
    });
    const inserted = await tx.execute(
      insertInto(tables.service_costs, {
        created: nowIso(),
        listingId: input.listingId,
        memo: transfer.memo,
        occurredAt: input.occurredAt,
        servicingAttendeeId: input.servicingId,
        transferId: valued<number>(posted.scalar((leg) => leg.id)),
      }).returning("transferId"),
    );
    return {
      amount: input.amount,
      id: insertedRowId(inserted, "transferId"),
      kind: "recorded",
      occurredAt: input.occurredAt,
    };
  });
};

/** A correction or reversal belongs to the original cost, even after the hold ends. */
export const postServiceCostAdjustment = (
  servicingId: number,
  costId: number,
  targetAmount: number,
  revision: number | null,
): Promise<CostEditResult> =>
  withTransaction<CostEditResult>(async (tx) => {
    const result = await tx.execute(
      sql`SELECT listing_id, occurred_at FROM service_costs
          WHERE servicing_attendee_id = ${servicingId} AND transfer_id = ${costId}`,
    );
    const [record] = resultRows<{
      listing_id: number | null;
      occurred_at: string;
    }>(result);
    if (!record) return { kind: "not_found" };
    const account = serviceCostAccount({
      listingId: record.listing_id,
      servicingId,
    });
    const amountFor = await loadCostAmounts([account], tx);
    const plan = planServiceCostAdjustment(
      { account, costId, occurredAt: record.occurred_at, ...amountFor(costId) },
      targetAmount,
      revision,
    );
    if (plan.kind !== "post") return plan;
    await postTransfersTx(tx, [await serviceCostTransfer(plan)]);
    return { kind: "saved" };
  });
