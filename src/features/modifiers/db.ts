/**
 * Modifiers table operations.
 *
 * Booking and admin pages read the current price rules without a cache.
 */

import { inOwnTx, ledgerTx } from "#accounting/ledger-tx.ts";
import { accountBalanceSubquery } from "#accounting/projection-sql.ts";
import {
  executeBatch,
  queryOne,
  requireOne,
  type TxScope,
} from "#db/client.ts";
import {
  type AggregateRecalculation,
  type AggregateValues,
  aggregateRepairs,
} from "#db/common-schema.ts";
import { pageIds, projectPageRows } from "#db/fill-together.ts";
import { linkTableSide } from "#db/link-table.ts";
import { queryAllOn } from "#db/on-tx.ts";
import { pickedColumns } from "#db/picked-columns.ts";
import type { ListsByIds } from "#db/query.ts";
import { readRows } from "#db/read.ts";
import {
  among,
  type Condition,
  equal,
  notEqual,
  whereTail,
} from "#db/select/expression.ts";
import { from, tableNode } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  typedSql,
} from "#db/sql.ts";
import { update } from "#db/write.ts";
import { map } from "#fp";
import { groupToMapForKeys } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Modifier } from "#types";
import type {
  CalcKind,
  ModifierDirection,
  ModifierScope,
  ModifierTrigger,
} from "./price.ts";

/** The stored modifier row. `totalRevenue` is not a column: every loader
 * projects it from the transfers ledger ({@link modifierRevenueSubquery}). */
export type ModifierRow = DecodedRowOf<"modifiers">;

/**
 * Modifier input fields for create/update (camelCase, mapped to columns).
 *
 * @unread-fields schema-driven: table.insert and table.update read each field
 *   by column key at run time.
 */
export type ModifierInput = {
  name: string;
  calcKind: CalcKind;
  calcValue: number;
  direction: ModifierDirection;
  active?: boolean;
  trigger?: ModifierTrigger;
  code?: string;
  codeIndex?: string | null;
  maxPerOrder?: number | null;
  minVisits?: number;
  scope?: ModifierScope;
  minSubtotal?: number;
  stock?: number | null;
};

/** The modifier row of a statement that names the table `modifiers` bare. */
const MODIFIER_ROW = tableNode(tables.modifiers, "modifiers");

/** Every stored modifier column, which the client decodes. */
const STORED_COLUMNS = pickedColumns(MODIFIER_ROW);

/**
 * Subquery projecting a modifier's revenue from the ledger: the modifier
 * account's NET balance (`balanceOf(modifier:M)`), read directly — never
 * negated. A surcharge bills the attendee (attendee→modifier), a discount funds
 * them (modifier→attendee), so the signed balance is exactly the modifier's net
 * effect on revenue. `idExpr` is the SQL for the modifier's id in the
 * surrounding query (always qualified — `modifiers.id` — because the correlated
 * subquery's FROM is `transfers`, which also has an `id`). Reused by every
 * modifier loader so revenue is read from the ledger in exactly one place,
 * never off the now-dropped column. The trailing `AS totalRevenue` names the
 * projected column.
 */
const modifierRevenueSubquery = (): SqlStatement =>
  sql`${accountBalanceSubquery("modifier", MODIFIER_ROW.id)} AS totalRevenue`;

/** A modifier row with the ledger-projected totalRevenue its loader selected.
 * SQLite can give the sum back as a bigint. */
type StoredModifier = ModifierRow & { totalRevenue: number | bigint };

const withRevenue = (row: StoredModifier): Modifier => ({
  ...row,
  totalRevenue: Number(row.totalRevenue),
});

const modifierSelect = (parts: readonly Condition[]): SqlStatement =>
  STORED_COLUMNS.decoded(
    sql`SELECT ${STORED_COLUMNS.list}, ${modifierRevenueSubquery()} FROM modifiers${whereTail(parts)} ORDER BY id ASC`,
  );

/** Read the modifiers the clauses select, decrypted, oldest first. */
const queryModifiersWhere = async (
  parts: readonly Condition[],
  tx?: TxScope,
): Promise<Modifier[]> =>
  (await queryAllOn<StoredModifier>(modifierSelect(parts), tx)).map(
    withRevenue,
  );

const activeOnly = () => [equal(MODIFIER_ROW.active, 1)];

/** The booking form reads active price rules with its questions. */
export const bookingModifierRows = () =>
  projectPageRows(
    typedSql<RowsStatement<StoredModifier>>(modifierSelect(activeOnly())),
    map(withRevenue),
  );

/** All modifiers as a page part, decrypted, ordered by id. */
export const allModifiersPart = () =>
  projectPageRows(
    typedSql<RowsStatement<StoredModifier>>(modifierSelect([])),
    map(withRevenue),
  );

/** Get all modifiers, decrypted, ordered by id. */
export const getAllModifiers = (): Promise<Modifier[]> =>
  queryModifiersWhere([]);

/** Get the active modifiers, decrypted, ordered by id. An optional transaction
 * reads the same rows through it, so a reachability guard inside a write
 * transaction sees that transaction's own earlier writes. */
export const getActiveModifiers = (tx?: TxScope): Promise<Modifier[]> =>
  queryModifiersWhere(activeOnly(), tx);

/** One modifier by id as a page part, with its ledger-projected totalRevenue. */
export const modifierPart = (id: number) =>
  projectPageRows(
    typedSql<RowsStatement<StoredModifier>>(
      modifierSelect([equal(MODIFIER_ROW.id, id)]),
    ),
    ([row]) => (row ? withRevenue(row) : null),
  );

/** Get a single modifier by id, decrypted, with its ledger-projected
 * totalRevenue. Admin edit and recalculate pages use this single-row read
 * because a plain table read returns only the stored {@link ModifierRow}. */
export const getModifier = async (id: number): Promise<Modifier | null> => {
  const row = await queryOne<StoredModifier>(
    modifierSelect([equal(MODIFIER_ROW.id, id)]),
  );
  return row ? withRevenue(row) : null;
};

export const MODIFIER_AGGREGATE_FIELDS = ["totalUses", "usageCount"] as const;

export type ModifierAggregateField = (typeof MODIFIER_AGGREGATE_FIELDS)[number];

export type ModifierAggregateValues = AggregateValues<ModifierAggregateField>;

export type ModifierAggregateRecalculation =
  AggregateRecalculation<ModifierAggregateField>;

/** Compare stored modifier count aggregates against usage rows. Takes the
 * stored {@link ModifierRow} because totalRevenue projects from the ledger
 * instead of a stored aggregate. */
export const getModifierAggregateRecalculation = async (
  modifier: ModifierRow,
): Promise<ModifierAggregateRecalculation> => {
  const row = await requireOne<ModifierAggregateValues>(
    sql`SELECT
       COALESCE(SUM(quantity), 0) AS totalUses,
       COUNT(*) AS usageCount
     FROM modifier_usages
     WHERE modifier_id = ${modifier.id}`,
  );
  return {
    totalUses: { current: modifier.totalUses, recalculated: row.totalUses },
    usageCount: {
      current: modifier.usageCount,
      recalculated: row.usageCount,
    },
  };
};

/**
 * Correct a modifier's projected revenue to `targetRevenue` in its own write
 * transaction — the standalone form of `ledgerTx.correct.modifierRevenue` (see
 * {@link ledgerTx}). Revenue is `balanceOf(modifier:M)`, so raising it credits the
 * modifier account (`writeoff → modifier`) and lowering it debits it
 * (`modifier → writeoff`). The signed balance moves by the delta either way. The
 * delta is recomputed from the current projection read inside the transaction, so
 * re-submitting the same target is idempotent and a no-op when already met.
 */
export const adjustModifierRevenue = inOwnTx(ledgerTx.correct.modifierRevenue);

/** Write the operator's typed modifier aggregates, or rebuild chosen ones from
 * the usage rows they count. */
export const modifierAggregates = aggregateRepairs(tables.modifiers, {
  totalUses: sql`COALESCE((SELECT SUM(quantity) FROM modifier_usages WHERE modifier_id = modifiers.id), 0)`,
  usageCount: sql`(SELECT COUNT(*) FROM modifier_usages WHERE modifier_id = modifiers.id)`,
});

/** The listings a "listings"-scoped modifier is charged on, keyed by modifier
 * id: `getIds` reads them (the admin scope editor), `setIds` replaces the set
 * on save (deduped, idempotent). */
export const modifierListings = linkTableSide(
  tables.modifier_listings,
  "modifierId",
  "listingId",
);

/** The groups a "groups"-scoped modifier is charged on, keyed by modifier id —
 * same shape as {@link modifierListings}. */
export const modifierGroups = linkTableSide(
  tables.modifier_groups,
  "modifierId",
  "groupId",
);

type ModifierListingLinkRow = { listing_id: number; modifier_id: number };

/** Build a batched modifier->listing scope lookup: the returned function runs
 * `buildSql` (given the bound id list) and buckets the rows by
 * modifier id. */
const modifierScopeListingIdsLookup =
  (buildSql: (modifierIds: SqlStatement) => SqlStatement) =>
  async (
    modifierIds: number[],
    tx?: TxScope,
  ): Promise<Map<number, number[]>> => {
    if (modifierIds.length === 0) return new Map();
    const rows = await queryAllOn<ModifierListingLinkRow>(
      buildSql(sqlList(modifierIds)),
      tx,
    );
    return groupToMapForKeys(
      modifierIds,
      (row: ModifierListingLinkRow) => row.modifier_id,
      (row) => row.listing_id,
    )(rows);
  };

/** Listing ids belonging to linked groups for each group-scoped modifier id. */
export const getModifierGroupListingIdsByModifierId =
  modifierScopeListingIdsLookup(
    (modifierIds) =>
      sql`SELECT modifierGroup.modifier_id, groupListing.listing_id AS listing_id
       FROM modifier_groups AS modifierGroup
         JOIN group_listings AS groupListing ON groupListing.group_id = modifierGroup.group_id
       WHERE modifierGroup.modifier_id IN (${modifierIds})`,
  );

/** Keep the question order, then the answer order within each question. */
export const modifierAnswerOptionsPart = () =>
  projectPageRows(
    from(tables.answers, { question: {} })
      .orderBy((answer) => [
        answer.question.sortOrder,
        answer.question.id,
        answer.sortOrder,
      ])
      .select((answer) => ({
        id: answer.id,
        question: answer.question.text,
        text: answer.text,
      })),
    (rows) =>
      rows.map(({ id, question, text }) => ({
        id,
        name: `${question} — ${text}`,
      })),
  );

export const modifierAnswerIdsPart = (modifierId: number) =>
  pageIds(from(tables.answers).where({ modifierId }).pick("id"));

/** Point the given answers at an "answer"-triggered modifier and clear any
 * answers previously pointing at it. Saving the editor is then idempotent,
 * and an answer carries at most one modifier. The links live on the answers
 * rows themselves (a `modifier_id` column), so this is a clear-then-point
 * batch rather than a link-table replace. */
export const setModifierAnswers = (
  modifierId: number,
  answerIds: number[],
): Promise<void> =>
  executeBatch([
    update(tables.answers, { modifierId: null }).where({
      modifierId,
    }),
    ...answerIds.map((id) =>
      update(tables.answers, { modifierId }).where({ id }),
    ),
  ]);

/** Selected answer id → the "answer"-trigger modifier it activates as a
 * single-element list (absent when the answer has no modifier). Keyed for
 * resolve so a modifier's quantity totals across every chosen answer pointing
 * at it. */
export const modifierIdsByAnswerId: ListsByIds = async (answerIds) =>
  new Map(
    (
      await readRows(
        from(tables.answers)
          .where((answer) => [
            among(answer.id, answerIds),
            notEqual(answer.modifierId, null),
          ])
          .pick("id", "modifierId"),
      )
    ).map(({ id, modifierId }) => [
      id,
      [requireValue(modifierId, `Answer ${id} has no linked modifier`)],
    ]),
  );
