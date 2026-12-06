/**
 * Ledger and database persistence for service cost writes and adjustments.
 */

import { costAccount, WORLD } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { postTransfers, postTransfersTx } from "#accounting/store.ts";
import { decrypt, encrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  ADJ_MEMO_PREFIX,
  loadServiceCostLegs,
  sumAdjustmentsByOriginal,
} from "#db/attendees/service-cost-legs.ts";
import type { RecordServiceCostInput } from "#db/attendees/servicing.ts";
import {
  COST_REPLAY_MISMATCH,
  costReferenceParts,
} from "#db/attendees/servicing-rules.ts";
import { queryOne, requireOne, withTransaction } from "#db/client.ts";
import { valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import type { TransferInput } from "#shared/ledger/types.ts";
import { nowIso } from "#shared/now.ts";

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
  source: costAccount(input.listingId),
});

/**
 * Look up an already-recorded service cost by transfer reference.
 * Throws {@link COST_REPLAY_MISMATCH} when the stored payload differs.
 * `occurredAt` is excluded so retries of dateless costs stay idempotent.
 */
export const matchingServiceCostReplayId = async (
  input: RecordServiceCostInput,
  reference: string,
): Promise<number | null> => {
  const stored = await queryOne<{
    transfer_id: number;
    amount: number;
    servicing_attendee_id: number;
    listing_id: number;
    memo: EnvKeyEncrypted;
  }>(
    sql`SELECT transfer.id AS transfer_id, transfer.amount,
            cost.servicing_attendee_id, cost.listing_id, cost.memo
       FROM transfers AS transfer
       JOIN service_costs AS cost ON cost.transfer_id = transfer.id
      WHERE transfer.reference = ${reference}`,
  );
  if (!stored) return null;
  const matches =
    stored.amount === input.amount &&
    stored.servicing_attendee_id === input.servicingId &&
    stored.listing_id === input.listingId &&
    (await decrypt(stored.memo)) === input.memo;
  if (!matches) throw new Error(COST_REPLAY_MISMATCH);
  return stored.transfer_id;
};

/** Post a service cost transfer and its `service_costs` row atomically. */
export const postServiceCostRecord = async (
  input: RecordServiceCostInput,
  transfer: TransferInput,
  encryptedMemo: string,
): Promise<number> => {
  // Derive transfer_id by reference lookup rather than last_insert_rowid()
  // so concurrent idempotent writes still resolve the committed row.
  await withTransaction(async (tx) => {
    await postTransfersTx(tx, [transfer]);
    const posted = from(tables.transfers).where({
      reference: transfer.reference,
    });
    await tx.execute(
      insertInto(
        tables.service_costs,
        {
          created: nowIso(),
          listingId: input.listingId,
          memo: encryptedMemo,
          occurredAt: input.occurredAt,
          servicingAttendeeId: input.servicingId,
          transferId: valued<number>(posted.scalar((leg) => leg.id)),
        },
        { or: "IGNORE", when: posted.exists() },
      ),
    );
  });
  const row = await requireOne<{ id: number }>(
    sql`SELECT id FROM transfers WHERE reference = ${transfer.reference}`,
  );
  return row.id;
};

/** Post the delta adjustment leg needed to move a cost to `targetAmount`. */
export const postServiceCostAdjustment = async (
  costId: number,
  listingId: number,
  originalAmount: number,
  targetAmount: number,
): Promise<void> => {
  const legs = await loadServiceCostLegs([listingId]);
  const currentAmount =
    originalAmount + (sumAdjustmentsByOriginal(legs).get(costId) ?? 0);
  const delta = targetAmount - currentAmount;
  if (delta === 0) return;
  const amount = Math.abs(delta);
  const cost = costAccount(listingId);
  const editRefParts = [
    "service_cost_edit",
    costId,
    currentAmount,
    targetAmount,
  ] as const;
  await postTransfers([
    {
      amount,
      destination: delta > 0 ? WORLD : cost,
      eventGroup: await eventGroup([...editRefParts]),
      kind: KIND.serviceCost,
      memo: await encrypt(`${ADJ_MEMO_PREFIX}${costId}`),
      occurredAt: nowIso(),
      reference: await legReference([...editRefParts]),
      source: delta > 0 ? cost : WORLD,
    },
  ]);
};
