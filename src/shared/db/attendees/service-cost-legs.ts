/**
 * The ledger legs of service costs: each original cost leg, and the
 * adjustment legs that later edits post against it.
 */

import {
  BUSINESS_COST,
  isServiceCostAccountType,
} from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import type { TransferEndpoints } from "#accounting/rows.ts";
import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  costAccountForTarget,
  type ServiceCostTarget,
} from "#db/attendees/servicing-rules.ts";
import { queryAll, queryOne } from "#db/client.ts";
import {
  type SqlStatement,
  sql,
  sqlJoin,
  sqlList,
  sqlLiteral,
} from "#db/sql.ts";
import { requiredMapValue, sumByKey, uniqueBy } from "#fp";
import { accountKey } from "#shared/ledger/account.ts";
import type { AccountRef } from "#shared/ledger/types.ts";

/** The transfer columns that a service-cost read needs: the id, the amount
 * and the account ends, which show the side of the cost account. A read
 * that selects the sealed memo adds it. */
type CostRow = TransferEndpoints & {
  id: number;
  amount: number;
};

const COST_ROW_SELECT = sql`id, source_type, source_id, dest_type, dest_id, amount`;

const getCostRow = async (costId: number): Promise<CostRow | null> =>
  queryOne<CostRow>(
    sql`SELECT ${COST_ROW_SELECT}
       FROM transfers
      WHERE id = ${costId} AND kind = ${sqlLiteral(KIND.serviceCost)}`,
  );

export const loadCostRow = async (costId: number): Promise<CostRow> => {
  const row = await getCostRow(costId);
  if (!row) throw new Error("service cost not found");
  return row;
};

/** The target that a `service_cost` transfer charges: a listing `cost:L`
 *  account or a service event's `business_cost:S` account. An increase leg
 *  holds the cost account as its source; a reduction leg holds it as its
 *  destination. */
export const costTargetOfRow = (row: CostRow): ServiceCostTarget => {
  const [type, id] = isServiceCostAccountType(row.source_type)
    ? [row.source_type, row.source_id]
    : [row.dest_type, row.dest_id];
  const numericId = Number(id);
  return type === BUSINESS_COST
    ? { kind: "business", servicingId: numericId }
    : { kind: "listing", listingId: numericId };
};

/** One service cost in the cost list of `/admin/servicing/:id`. The id is the
 *  id of the original cost leg, which the edit route takes. The amount is
 *  the original amount with each adjustment applied. `listingId` is null for
 *  an other business cost. The memo is opened. */
export type ServicingCostRecord = {
  amount: number;
  date: string;
  id: number;
  listingId: number | null;
  memo: string;
};

/** The start of the memo of an adjustment leg, which names its original
 *  cost. The `\x00` prefix cannot match a memo that an operator types,
 *  because form input cannot hold NUL bytes. */
export const ADJ_MEMO_PREFIX = "\x00svc_adj:";
const EDIT_COST_MEMO = new RegExp(`^${ADJ_MEMO_PREFIX}(\\d+)$`);

/** One `service_cost` leg: its id and amount, and whether it raised the
 *  cost. An adjustment leg also names the original cost that it corrects.
 *  An original cost leg names null. */
type DecodedCostLeg = {
  id: number;
  amount: number;
  isIncrease: boolean;
  adjustsOriginalId: number | null;
};

const accountScopeSql = (
  type: string,
  group: readonly AccountRef[],
): SqlStatement => {
  const inIds = sqlList(group.map((account) => account.id));
  return sql`((source_type = ${type} AND source_id IN (${inIds})) OR (dest_type = ${type} AND dest_id IN (${inIds})))`;
};

const accountForCostRecord =
  (servicingId: number) =>
  (record: { listing_id: number | null }): AccountRef =>
    costAccountForTarget(
      record.listing_id === null
        ? { kind: "business", servicingId }
        : { kind: "listing", listingId: record.listing_id },
    );

/** Every `service_cost` leg of these cost accounts, read in one query. The
 *  memo of each leg tells an original cost leg from an adjustment. Both the
 *  edit flow and the cost list share this read. */
export const loadServiceCostLegs = async (
  accounts: readonly AccountRef[],
): Promise<DecodedCostLeg[]> => {
  // Each caller gives at least one account, so there is no guard for an
  // empty list. An empty list is a bug in the caller.
  const byType = Map.groupBy(accounts, (account) => account.type);
  const clauses = [...byType.entries()].map(([type, group]) =>
    accountScopeSql(type, group),
  );
  const scope = sqlJoin(clauses, sql` OR `);
  const legs = await queryAll<CostRow & { memo: EnvKeyEncrypted }>(
    sql`SELECT ${COST_ROW_SELECT}, memo FROM transfers
      WHERE kind = ${sqlLiteral(KIND.serviceCost)}
        AND (${scope})
      ORDER BY id`,
  );
  return Promise.all(
    legs.map(async (leg): Promise<DecodedCostLeg> => {
      const match = (await decrypt(leg.memo)).match(EDIT_COST_MEMO);
      return {
        adjustsOriginalId: match ? Number(match[1]) : null,
        amount: leg.amount,
        id: leg.id,
        isIncrease: isServiceCostAccountType(leg.source_type),
      };
    }),
  );
};

type AdjustmentCostLeg = DecodedCostLeg & { adjustsOriginalId: number };

/** The net adjustment of each original cost, by its id. An increase leg
 *  adds its amount, and a reduction leg takes it away. An original cost leg
 *  adds nothing. */
export const sumAdjustmentsByOriginal = (
  legs: DecodedCostLeg[],
): Map<number, number> =>
  sumByKey(
    (leg: AdjustmentCostLeg) => leg.adjustsOriginalId,
    (leg) => (leg.isIncrease ? leg.amount : -leg.amount),
  )(
    legs.filter(
      (leg): leg is AdjustmentCostLeg => leg.adjustsOriginalId !== null,
    ),
  );

/**
 * The service costs of one service event. The ledger only adds rows, so the
 * current amount of a cost is its original `cost:L` leg plus each adjustment
 * leg whose memo names that leg. The global key opens each memo for display.
 */
export const getServicingCosts = async (
  servicingId: number,
): Promise<ServicingCostRecord[]> => {
  const records = await queryAll<{
    transfer_id: number;
    listing_id: number | null;
    occurred_at: string;
    memo: EnvKeyEncrypted;
  }>(
    sql`SELECT transfer_id, listing_id, occurred_at, memo FROM service_costs WHERE servicing_attendee_id = ${servicingId} ORDER BY occurred_at, transfer_id`,
  );
  if (records.length === 0) return [];
  const accounts = uniqueBy(accountKey)(
    records.map(accountForCostRecord(servicingId)),
  );
  const legs = await loadServiceCostLegs(accounts);
  const adjustmentsByOriginal = sumAdjustmentsByOriginal(legs);
  const baseAmountById = new Map(legs.map((leg) => [leg.id, leg.amount]));
  const costAmount = (id: number): number =>
    requiredMapValue(baseAmountById, id) + (adjustmentsByOriginal.get(id) ?? 0);
  // The records come in date order. Promise.all keeps that order, so the
  // list does not move while the memos open.
  return Promise.all(
    records.map(
      async (r): Promise<ServicingCostRecord> => ({
        amount: costAmount(r.transfer_id),
        date: r.occurred_at,
        id: r.transfer_id,
        listingId: r.listing_id,
        memo: await decrypt(r.memo),
      }),
    ),
  );
};
