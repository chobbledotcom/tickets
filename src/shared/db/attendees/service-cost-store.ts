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
  matchesStoredCostReplay,
  planServiceCostAdjustment,
  type RecordServiceCostInput,
  type ServiceCostPlan,
  type ServiceCostReceipt,
  type StoredCostReplay,
  serviceCostAccount,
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

const serviceCostTransfer = async (
  { leg, memo, parts }: ServiceCostPlan,
  occurredAt: string,
  reference?: string,
): Promise<TransferInput & { memo: EnvKeyEncrypted }> => ({
  ...leg,
  eventGroup: await eventGroup(parts),
  kind: KIND.serviceCost,
  memo: await encrypt(memo),
  occurredAt,
  reference: reference ?? (await legReference(parts)),
});

/** A new reference has no transfer. Any existing transfer must still belong to
 * the same live service cost, even after the original event was deleted. */
const costReplayOrNull = async (
  tx: TxScope,
  input: RecordServiceCostInput,
  { reference, source }: TransferInput,
): Promise<ServiceCostReceipt | null> => {
  const result = await tx.execute(
    sql`SELECT transfer.id AS transfer_id, transfer.amount,
            cost.servicing_attendee_id, cost.listing_id, cost.memo, cost.occurred_at
       FROM transfers AS transfer
       LEFT JOIN service_costs AS cost ON cost.transfer_id = transfer.id
      WHERE transfer.reference = ${reference}`,
  );
  const [stored] = resultRows<{
    transfer_id: number;
    amount: number;
    servicing_attendee_id: number | null;
    occurred_at: string | null;
    listing_id: number | null;
    memo: EnvKeyEncrypted | null;
  }>(result);
  if (!stored) return null;
  const replay: StoredCostReplay = {
    amount: stored.amount,
    listingId: stored.listing_id,
    memo: stored.memo === null ? null : await decrypt(stored.memo),
    occurredAt: stored.occurred_at,
    servicingId: stored.servicing_attendee_id,
    transferId: stored.transfer_id,
  };
  if (!matchesStoredCostReplay(replay, input)) {
    throw new CostReplayMismatchError(COST_REPLAY_MISMATCH);
  }
  const amountFor = await loadCostAmounts([source], tx);
  return {
    amount: amountFor(replay.transferId).amount,
    id: replay.transferId,
    kind: "replayed",
    occurredAt: replay.occurredAt,
  };
};

/** Post a service cost transfer and its `service_costs` row atomically. */
export const postServiceCostRecord = async (
  input: RecordServiceCostInput,
  plan: ServiceCostPlan,
): Promise<ServiceCostReceipt> => {
  const transfer = await serviceCostTransfer(
    plan,
    input.occurredAt,
    input.reference,
  );
  return withTransaction<ServiceCostReceipt>(async (tx) => {
    const prior = await costReplayOrNull(tx, input, transfer);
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
      sql`SELECT listing_id FROM service_costs
          WHERE servicing_attendee_id = ${servicingId} AND transfer_id = ${costId}`,
    );
    const [record] = resultRows<{ listing_id: number | null }>(result);
    if (!record) return { kind: "not_found" };
    const account = serviceCostAccount({
      listingId: record.listing_id,
      servicingId,
    });
    const amountFor = await loadCostAmounts([account], tx);
    const plan = planServiceCostAdjustment(
      { account, costId, ...amountFor(costId) },
      targetAmount,
      revision,
    );
    if (plan.kind !== "post") return plan;
    await postTransfersTx(tx, [await serviceCostTransfer(plan, nowIso())]);
    return { kind: "saved" };
  });
