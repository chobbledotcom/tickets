/**
 * Ledger and database persistence for service cost writes and adjustments.
 */

import { WORLD } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { postTransfersTx } from "#accounting/store.ts";
import { decrypt, encrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { SERVICING_KIND } from "#db/attendees/kind.ts";
import {
  ADJ_MEMO_PREFIX,
  loadCostAmounts,
} from "#db/attendees/service-cost-legs.ts";
import type { RecordServiceCostInput } from "#db/attendees/servicing.ts";
import {
  COST_REPLAY_MISMATCH,
  CostReplayMismatchError,
  costAccountForTarget,
  costReferenceParts,
  costTargetForInput,
  LISTING_NOT_HELD,
  ListingNotHeldError,
  matchesStoredCostReplay,
  type StoredCostReplay,
} from "#db/attendees/servicing-rules.ts";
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
      throw new Error("servicing event not found");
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

/** Build the encrypted transfer input for a service cost record. */
export const serviceCostTransfer = async (
  input: RecordServiceCostInput,
): Promise<TransferInput> => ({
  amount: input.amount,
  destination: WORLD,
  eventGroup: await eventGroup([...costReferenceParts(input)]),
  kind: KIND.serviceCost,
  memo: await encrypt(input.memo),
  occurredAt: input.occurredAt,
  reference:
    input.reference ?? (await legReference([...costReferenceParts(input)])),
  source: costAccountForTarget(costTargetForInput(input)),
});

export type ServiceCostReceipt = {
  kind: "recorded" | "replayed";
  id: number;
  amount: number;
  occurredAt: string;
};

/** A new reference has no transfer. Any existing transfer must still belong to
 * the same live service cost, even after the original event was deleted. */
const costReplayOrNull = async (
  tx: TxScope,
  input: RecordServiceCostInput,
  reference: string,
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
    servicingId: stored.servicing_attendee_id,
    transferId: stored.transfer_id,
  };
  if (stored.occurred_at === null || !matchesStoredCostReplay(replay, input)) {
    throw new CostReplayMismatchError(COST_REPLAY_MISMATCH);
  }
  const account = costAccountForTarget(costTargetForInput(input));
  const amountFor = await loadCostAmounts([account], tx);
  return {
    amount: amountFor(replay.transferId).amount,
    id: replay.transferId,
    kind: "replayed",
    occurredAt: stored.occurred_at,
  };
};

/** Post a service cost transfer and its `service_costs` row atomically. */
export const postServiceCostRecord = (
  input: RecordServiceCostInput,
  transfer: TransferInput,
  encryptedMemo: string,
): Promise<ServiceCostReceipt> =>
  withTransaction<ServiceCostReceipt>(async (tx) => {
    const prior = await costReplayOrNull(tx, input, transfer.reference);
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
        memo: encryptedMemo,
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

export type CostEditResult =
  | { kind: "not_found" }
  | { kind: "reversed" }
  | { kind: "stale"; amount: number }
  | { kind: "saved" };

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
    const target = costTargetForInput({
      listingId: record.listing_id,
      servicingId,
    });
    const cost = costAccountForTarget(target);
    const amountFor = await loadCostAmounts([cost], tx);
    const current = amountFor(costId);
    const delta = targetAmount - current.amount;
    if (delta === 0) return { kind: "saved" };
    if (current.amount === 0) return { kind: "reversed" };
    if (revision !== current.revision) {
      return { amount: current.amount, kind: "stale" };
    }
    const parts = ["service_cost_revision", costId, revision, targetAmount];
    await postTransfersTx(tx, [
      {
        amount: Math.abs(delta),
        destination: delta > 0 ? WORLD : cost,
        eventGroup: await eventGroup(parts),
        kind: KIND.serviceCost,
        memo: await encrypt(`${ADJ_MEMO_PREFIX}${costId}`),
        occurredAt: nowIso(),
        reference: await legReference(parts),
        source: delta > 0 ? cost : WORLD,
      },
    ]);
    return { kind: "saved" };
  });
