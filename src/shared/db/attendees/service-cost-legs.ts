/**
 * The ledger legs of service costs: each original cost leg, and the
 * adjustment legs that later edits post against it.
 */

import { isServiceCostAccountType } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  ADJ_MEMO_PREFIX,
  serviceCostBalance,
} from "#db/attendees/service-cost-rules.ts";
import { resultRows, type TxScope } from "#db/client.ts";
import { combinePageParts, pageRows, readPart } from "#db/fill-together.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlLiteral,
  typedSql,
} from "#db/sql.ts";
import { requiredMapValue } from "#fp";
import type { AccountRef } from "#shared/ledger/types.ts";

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

/** A correction can reverse the direction of the original transfer. */
const costLegs = (accounts: SqlStatement) =>
  typedSql<RowsStatement<CostLeg>>(
    sql`WITH cost_account(type, id) AS (${accounts})
        SELECT id, source_type, amount, memo FROM transfers
         WHERE kind = ${sqlLiteral(KIND.serviceCost)}
           AND ((source_type, source_id) IN cost_account
             OR (dest_type, dest_id) IN cost_account)
         ORDER BY id DESC`,
  );

/** The newest transfer id is the revision on the form and in the write guard. */
const costAmounts = async (legs: CostLeg[]) => {
  const changes = await Promise.all(legs.map(costChange));
  const byCost = Map.groupBy(changes, (change) => change.costId);
  return (id: number) => serviceCostBalance(requiredMapValue(byCost, id));
};

export const loadCostAmounts = async (account: AccountRef, tx: TxScope) => {
  const statement = costLegs(sql`VALUES (${account.type}, ${account.id})`);
  return costAmounts(resultRows(await tx.execute(statement)));
};

type CostRow = {
  transfer_id: number;
  listing_id: number | null;
  occurred_at: string;
  memo: EnvKeyEncrypted;
};

const costRecords = async (records: CostRow[], legs: CostLeg[]) => {
  if (records.length === 0) return [];
  const amountFor = await costAmounts(legs);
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

export const servicingCostsPart = (
  servicingId: number,
  transferId?: number,
) => {
  const selected = sql`cost.servicing_attendee_id = ${servicingId}
    ${transferId === undefined ? sql`` : sql`AND cost.transfer_id = ${transferId}`}`;
  const records = typedSql<RowsStatement<CostRow>>(
    sql`SELECT transfer_id, listing_id, occurred_at, memo FROM service_costs AS cost
         WHERE ${selected}
         ORDER BY occurred_at, transfer_id`,
  );
  // The original transfer names the account even after the listing or hold goes.
  const accounts = sql`SELECT original.source_type, original.source_id
    FROM service_costs AS cost
    JOIN transfers AS original ON original.id = cost.transfer_id
    WHERE ${selected}`;
  return combinePageParts(
    { legs: pageRows(costLegs(accounts)), records: pageRows(records) },
    (data) => costRecords(data.records, data.legs),
  );
};

export const getServicingCosts = (servicingId: number, transferId?: number) =>
  readPart(servicingCostsPart(servicingId, transferId));
