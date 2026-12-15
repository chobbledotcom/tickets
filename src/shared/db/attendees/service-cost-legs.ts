/**
 * The ledger legs of service costs: each original cost leg, and the
 * adjustment legs that later edits post against it.
 */

import { isServiceCostAccountType } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  costAccountForTarget,
  costTargetForInput,
} from "#db/attendees/servicing-rules.ts";
import { queryAll, resultRows, type TxScope } from "#db/client.ts";
import {
  type SqlStatement,
  sql,
  sqlJoin,
  sqlList,
  sqlLiteral,
} from "#db/sql.ts";
import { requiredMapValue, sumOf, uniqueBy } from "#fp";
import { accountKey } from "#shared/ledger/account.ts";
import type { AccountRef } from "#shared/ledger/types.ts";
import { itemAt } from "#shared/required-value.ts";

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
  revision: number;
};

/** The start of the memo of an adjustment leg, which names its original
 *  cost. The `\x00` prefix cannot match a memo that an operator types,
 *  because form input cannot hold NUL bytes. */
export const ADJ_MEMO_PREFIX = "\x00svc_adj:";
const EDIT_COST_MEMO = new RegExp(`^${ADJ_MEMO_PREFIX}(\\d+)$`);

type CostLeg = {
  id: number;
  amount: number;
  source_type: string;
  memo: EnvKeyEncrypted;
};

const costChange = async (leg: CostLeg) => {
  const match = (await decrypt(leg.memo)).match(EDIT_COST_MEMO);
  return {
    amount: isServiceCostAccountType(leg.source_type)
      ? leg.amount
      : -leg.amount,
    costId: match ? Number(match[1]) : leg.id,
    id: leg.id,
  };
};

const accountScopeSql = (
  type: string,
  group: readonly AccountRef[],
): SqlStatement => {
  const inIds = sqlList(group.map((account) => account.id));
  return sql`((source_type = ${type} AND source_id IN (${inIds})) OR (dest_type = ${type} AND dest_id IN (${inIds})))`;
};

/** The latest transfer id distinguishes two visits to the same amount.
 * The cost list and the write transaction must use the same revision. */
export const loadCostAmounts = async (
  accounts: readonly AccountRef[],
  tx?: TxScope,
) => {
  const byType = Map.groupBy(accounts, (account) => account.type);
  const clauses = [...byType.entries()].map(([type, group]) =>
    accountScopeSql(type, group),
  );
  const scope = sqlJoin(clauses, sql` OR `);
  const statement = sql`SELECT id, source_type, amount, memo FROM transfers
      WHERE kind = ${sqlLiteral(KIND.serviceCost)}
        AND (${scope})
      ORDER BY id DESC`;
  const legs = tx
    ? resultRows<CostLeg>(await tx.execute(statement))
    : await queryAll<CostLeg>(statement);
  const changes = await Promise.all(legs.map(costChange));
  const byCost = Map.groupBy(changes, (change) => change.costId);
  return (id: number) => {
    const group = requiredMapValue(byCost, id);
    const latest = itemAt(group, 0, "Missing original service cost");
    return {
      amount: sumOf((change: typeof latest) => change.amount)(group),
      revision: latest.id,
    };
  };
};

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
  const accounts = records.map(({ listing_id }) => {
    const target = costTargetForInput({ listingId: listing_id, servicingId });
    return costAccountForTarget(target);
  });
  const amountFor = await loadCostAmounts(uniqueBy(accountKey)(accounts));
  // The records come in date order. Promise.all keeps that order, so the
  // list does not move while the memos open.
  return Promise.all(
    records.map(
      async (r): Promise<ServicingCostRecord> => ({
        ...amountFor(r.transfer_id),
        date: r.occurred_at,
        id: r.transfer_id,
        listingId: r.listing_id,
        memo: await decrypt(r.memo),
      }),
    ),
  );
};
