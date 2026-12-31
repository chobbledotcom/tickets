/**
 * Read queries over the transfers ledger.
 *
 * Figures once stored on domain rows (an attendee's balance, a listing's
 * income, a modifier's revenue) are worked out from the ledger here.
 * The balance queries add up signed amounts in SQL rather than loading every
 * transfer into memory. Each transfer adds its amount to the destination
 * account and subtracts it from the source account. An account's balance is
 * therefore the sum of those signed rows. The ledger holds one currency (enforced
 * on writes), so adding amounts up is always safe.
 */

import { queryBatch, resultRows, type TxScope } from "#db/client.ts";
import { type PagePart, projectPageRows, readPart } from "#db/fill-together.ts";
import {
  type Condition,
  desc,
  type Expr,
  equal,
  inQuery,
  literal,
  or,
  type ValuesStatement,
  valued,
  wholeCondition,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  sqlLiteral,
  typedSql,
} from "#db/sql.ts";
import { groupToMap, unique, uniqueBy } from "#fp";
import { accountKey } from "#shared/ledger/account.ts";
import type { TransferListScope } from "#shared/ledger/scope.ts";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import {
  ATTENDEE,
  BUSINESS_COST,
  COST,
  EXTERNAL,
  FEE_INCOME,
  isRowAccountType,
  MODIFIER,
  REVENUE,
  type RowAccountType,
  SERVICE_COST_ACCOUNT_TYPES,
} from "./accounts.ts";
import {
  figureOf,
  listingIncomeSubquery,
  owedBy,
  recognisedIncomeOf,
} from "./figures.ts";
import { KIND } from "./kinds.ts";
import { measuresPart } from "./measure-reads.ts";
import {
  accountBalanceSubquery,
  accountsAmong,
  amountOf,
  attendeeOwedSubquery,
  balanceIn,
  everyAccountAmong,
  everyAccountOf,
  type Leg,
  ledgerLegs,
  modifierLeg,
  ofKind,
  touching,
} from "./projection-sql.ts";
import { LEDGER_ROW, type LedgerRange, occurredAtRange } from "./range.ts";
import {
  byColumnIn,
  selectTransfers,
  type TransferRead,
  transferStatement,
  transfersPart,
} from "./rows.ts";

/** Newest first by business time, ties broken by id so the order is stable. */
const newestFirst = (leg: Leg): SqlStatement[] => [
  desc(leg.occurredAt),
  desc(leg.id),
];

/** The WHERE scope for "every transfer touching any of these accounts".
 *  One group per account type. */
const accountsScope = (accounts: readonly AccountRef[]): Expr<boolean> =>
  or(
    ...[...Map.groupBy(accounts, ({ type }) => type)].flatMap(
      ([type, sameType]) =>
        touching(
          accountsAmong(
            type,
            sameType.map(({ id }) => id),
          ),
        )(LEDGER_ROW),
    ),
  );

const accountTransfersRead =
  (accounts: readonly AccountRef[]): TransferRead =>
  (ledger) =>
    ledger.where(() => accountsScope(accounts));

const accountTransfersPart = (accounts: readonly AccountRef[]) =>
  transfersPart(accountTransfersRead(accounts));

/** Every transfer touching any requested account, grouped by account key. */
export const transfersByAccounts = async (
  accounts: readonly AccountRef[],
): Promise<ReadonlyMap<string, Transfer[]>> => {
  const requested = uniqueBy(accountKey)([...accounts]);
  if (requested.length === 0) return new Map();
  const wanted = new Set(requested.map(accountKey));
  const transfers = await readPart(accountTransfersPart(requested));
  const touching = transfers.flatMap((transfer) =>
    uniqueBy(accountKey)([transfer.source, transfer.destination])
      .filter((account) => wanted.has(accountKey(account)))
      .map((account) => ({ key: accountKey(account), transfer })),
  );
  const byAccount = Map.groupBy(touching, ({ key }) => key);
  return new Map(
    requested.map((account) => {
      const key = accountKey(account);
      return [key, (byAccount.get(key) ?? []).map(({ transfer }) => transfer)];
    }),
  );
};

/** Every transfer touching `account`, as source or destination. */
export const transfersByAccountPart = (account: AccountRef) =>
  accountTransfersPart([account]);

export const transfersByAccount = (account: AccountRef): Promise<Transfer[]> =>
  readPart(transfersByAccountPart(account));

const transferAccountIds = (
  rows: ReturnType<typeof transferStatement>,
  types: readonly RowAccountType[],
  ownId?: number,
): ValuesStatement<number> => {
  const typeList = sqlList(types);
  const base = sql`WITH visible AS (${rows})
    SELECT CAST(source_id AS INTEGER) AS id FROM visible
    WHERE source_type IN (${typeList})
    UNION
    SELECT CAST(dest_id AS INTEGER) AS id FROM visible
    WHERE dest_type IN (${typeList})`;
  return ownId === undefined
    ? typedSql<ValuesStatement<number>>(base)
    : typedSql<ValuesStatement<number>>(
        sql`${base} UNION SELECT ${ownId} AS id`,
      );
};

/** The account ids of these row-backed types that touch `account`, plus the
 *  account itself when its type belongs to the asked table. */
export const accountTransferAccountIds = (
  account: AccountRef,
  types: readonly RowAccountType[],
): ValuesStatement<number> => {
  const ownId =
    isRowAccountType(account.type) && types.includes(account.type)
      ? Number(account.id)
      : undefined;
  return transferAccountIds(
    transferStatement(accountTransfersRead([account])(from(tables.transfers))),
    types,
    ownId,
  );
};

/** Keep each sale and its price changes under the order that posted them. */
export const orderLegs = (groups: readonly string[]) =>
  byColumnIn("eventGroup", groups)(ledgerLegs());

type OrderModifierRow = {
  amount: number | bigint;
  event_group: string;
  name: string | null;
};

const modifierLegsFor = (
  eventGroups: readonly string[] | ValuesStatement<string>,
) =>
  "sql" in eventGroups
    ? ledgerLegs().where((leg) => inQuery(leg.eventGroup, eventGroups))
    : orderLegs(unique([...eventGroups]));

/** The modifiers that changed the price of each booking order, keyed by the
 *  order's event group. It reads the order's `modifier` legs, so each figure is
 *  the one the sale posted, and a discount keeps its minus sign. */
export const orderModifierLinesPart = (
  eventGroups: readonly string[] | ValuesStatement<string>,
  deletedName: string,
) => {
  const hasGroups = "sql" in eventGroups || eventGroups.length > 0;
  const modifierId = (leg: Leg): Expr<number> =>
    valued(sql`CAST(${modifierLeg.accountId(leg)} AS INTEGER)`);
  return projectPageRows(
    hasGroups
      ? modifierLegsFor(eventGroups)
          .where(modifierLeg.filter)
          // A deleted modifier keeps its own amount, even if several names are gone.
          .leftJoin("modifier", tables.modifiers, (leg) =>
            equal(leg.modifier.id, modifierId(leg)),
          )
          .groupBy((leg) => [leg.eventGroup, modifierId(leg)])
          .orderBy((leg) => [leg.eventGroup, modifierId(leg)])
          .select((leg) => ({
            amount: modifierLeg.signedAmount(leg),
            event_group: leg.eventGroup,
            name: leg.modifier.name,
          }))
      : null,
    groupToMap(
      (row: OrderModifierRow) => row.event_group,
      (row: OrderModifierRow) => ({
        amount: Number(row.amount),
        name: row.name ?? deletedName,
      }),
    ),
  );
};

/** The whole ledger. For tests and small reports. Scoped reads are preferred on
 *  hot paths. */
export const allTransfers = (): Promise<Transfer[]> =>
  selectTransfers(queryBatch);

/** Legs shown on the operator-facing ledger list. Routine checkout cash
 * plumbing ("Card / bank → <attendee>" and its refund mirror) stays hidden.
 * Owner-entered manual rows and service cost legs remain visible even when they
 * record an external cost. */
const VISIBLE_TRANSFER_SCOPE = wholeCondition(
  sql`(source_type != ${sqlLiteral(EXTERNAL)} AND dest_type != ${sqlLiteral(EXTERNAL)} OR kind LIKE 'manual\\_%' ESCAPE '\\' OR kind = ${sqlLiteral(KIND.serviceCost)})`,
);

/** The legs that match `scope`. An empty listing list matches no leg, so the
 *  read skips the database. */
const transferLegScope =
  (scope: TransferListScope) =>
  (leg: Leg): Condition => {
    switch (scope.kind) {
      case "all":
        return true;
      case "business_cost":
        return touching(everyAccountOf(BUSINESS_COST))(leg);
      case "listings": {
        const ids = scope.ids.map((id) => String(id));
        return or(
          touching(accountsAmong(literal(REVENUE), ids))(leg),
          touching(accountsAmong(literal(COST), ids))(leg),
        );
      }
    }
  };

/**
 * The visible transfer list for the operator ledger: newest first, capped at
 * `limit`, bounded to `range`, and scoped by `scope`. It hides routine
 * `external:world` cash legs. Owner-entered manual external rows and service
 * cost legs stay visible. Order and limit run in SQL so the whole ledger is
 * never loaded.
 */
const visibleTransferRead =
  (range: LedgerRange, scope: TransferListScope, limit: number): TransferRead =>
  (ledger) =>
    ledger
      .where((leg) => [
        VISIBLE_TRANSFER_SCOPE,
        ...occurredAtRange(range),
        transferLegScope(scope)(leg),
      ])
      .orderBy(newestFirst)
      .limit(limit);

export const visibleTransfersPart = (
  range: LedgerRange,
  scope: TransferListScope,
  limit: number,
) => transfersPart(visibleTransferRead(range, scope, limit));

/** The account ids of these row-backed types that the visible transfers touch.
 *  The subquery repeats the visible transfer read, so a page names its rows in
 *  the same batch. */
export const visibleTransferAccountIds = (
  range: LedgerRange,
  scope: TransferListScope,
  limit: number,
  types: readonly RowAccountType[],
): ValuesStatement<number> =>
  transferAccountIds(
    transferStatement(
      visibleTransferRead(range, scope, limit)(from(tables.transfers)),
    ),
    types,
  );

type ActivityBoundsRow = {
  min_ms: number | bigint | null;
  max_ms: number | bigint | null;
};

const transferActivityBounds = ([answer]: ActivityBoundsRow[]) => {
  const row = requireValue(answer, "Missing transfer date bounds");
  if (row.min_ms === null || row.max_ms === null) return null;
  return { maxMs: Number(row.max_ms), minMs: Number(row.min_ms) };
};

/** The date pickers always span the whole ledger, even for one group. */
export const transferActivityBoundsPart = () =>
  projectPageRows(
    typedSql<RowsStatement<ActivityBoundsRow>>(
      sql`SELECT MIN(occurred_at) AS min_ms, MAX(occurred_at) AS max_ms FROM transfers`,
    ),
    transferActivityBounds,
  );

/** The headline figures the ledger stats table shows for a range. */
type LedgerTotals = {
  /** Recognised revenue across all listings (gross sales ± write-off adjustments). */
  income: number;
  /** Net receivable arising in the range (Σ attendee debits − credits). */
  due: number;
  /** Cash handed back (`refund_cash` legs). */
  refunded: number;
  /** Net booking-fee income (`fee` credits − `refund_fee` debits). */
  fees: number;
  /** Net costs of service events across listings and other business costs. */
  servicingCosts: number;
};

/**
 * The headline ledger figures over `range`, in one pass. Income reads the
 * same definitions as `listingMoneyTotalsPart`, over every revenue account. Over
 * "forever", `due` is the current total outstanding.
 */
export const ledgerTotalsPart = (range: LedgerRange): PagePart<LedgerTotals> =>
  measuresPart(
    {
      due: owedBy(everyAccountOf(ATTENDEE)),
      fees: balanceIn(everyAccountOf(FEE_INCOME)),
      income: recognisedIncomeOf(everyAccountOf(REVENUE)),
      refunded: amountOf(ofKind(KIND.refundCash)),
      servicingCosts: figureOf(
        "servicingCosts",
        everyAccountAmong(SERVICE_COST_ACCOUNT_TYPES),
      ),
    },
    range,
  );

/** Total other business costs (on `business_cost:*` accounts) over `range`. */
export const businessCostTotalsPart = (range: LedgerRange) =>
  measuresPart(
    {
      servicingCosts: figureOf("servicingCosts", everyAccountOf(BUSINESS_COST)),
    },
    range,
  );

/**
 * Read a single projected money figure (a scalar `transfers` subquery) THROUGH an
 * open write transaction. The figure then reflects this transaction's own
 * uncommitted legs and — crucially — is read under the write lock. A correction
 * that recomputes its delta from a freshly-read current figure inside the same
 * transaction it posts into is therefore idempotent. A second submit of the same
 * target reads the first's committed adjustment and computes a zero delta.
 */
const readProjectedFigureTx = async (
  tx: TxScope,
  subquery: SqlStatement,
): Promise<number> => {
  const rows = resultRows<{ figure: number | bigint }>(
    await tx.execute(sql`SELECT ${subquery} AS figure`),
  );
  const [row] = firstOf(
    rows,
    "readProjectedFigureTx: scalar query returned no row",
  );
  return Number(row.figure);
};

/** A figure read by turning one id into its subquery. */
const figureBySubqueryTx =
  (subquery: (id: string) => SqlStatement) =>
  (tx: TxScope, id: number): Promise<number> =>
    readProjectedFigureTx(tx, subquery(String(id)));

/** What an attendee currently owes (−balanceOf(attendee)) read in-transaction. */
export const attendeeOwedTx = figureBySubqueryTx(attendeeOwedSubquery);

/** A listing's currently projected income (gross credits less write-off debits)
 *  read in-transaction — the figure {@link adjustListingIncome} corrects. */
export const listingIncomeTx = figureBySubqueryTx(listingIncomeSubquery);

/** A modifier's currently projected net revenue (balanceOf(modifier)) read
 *  in-transaction — the figure {@link adjustModifierRevenue} corrects. */
export const modifierRevenueTx = figureBySubqueryTx((id) =>
  accountBalanceSubquery(MODIFIER, id),
);
