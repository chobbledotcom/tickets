// effects: pure
/**
 * Reads over the declared tables, said as functions.
 *
 * `from(table, joins)` joins along declared references. A key of `joins` names
 * a referring column of its parent table without the `_id`. `via(child, key)`
 * joins the rows of `child` whose reference points back at the parent. A join
 * is a left join when its column can hold nothing, when `via(…).optional()`
 * asks for one, or when it hangs below another left join.
 *
 * Every table in a read is a node: its properties are its columns and its
 * joined nodes. A read becomes a statement that runs alone or in a batch.
 */

import type { InValue } from "@libsql/client";
import {
  and,
  type Condition,
  type Expr,
  matchesNothing,
  matching,
  matchingNothing,
  type ValuesStatement,
  valued,
  whereTail,
  wholeCondition,
} from "#db/select/expression.ts";
import {
  type ColumnOf,
  type CountRow,
  type Joins,
  type Node,
  type None,
  type Out,
  type Picked,
  type Query,
  type Selection,
  type Spec,
  type Valued,
  Via,
  type Where,
} from "#db/select/shape.ts";
import { fromColumn, withSources } from "#db/select/sources.ts";
import {
  type ReferenceOf,
  referenceOf,
  type TableHandle,
  type TableName,
} from "#db/select/tables.ts";
import {
  isSqlStatement,
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlAliased,
  sqlCommas,
  sqlJoin,
  sqlName,
} from "#db/sql.ts";
import { fieldName } from "#shared/column-names.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { collectItems, stateCell } from "#shared/fp-cells.ts";
import { requireValue } from "#shared/required-value.ts";

type NodeFn<Root, Result> = (node: Root) => Result;

/** A node as the builder holds it, before the types name its columns. */
type Handle = Record<string, unknown>;

type OnHandle = NodeFn<Handle, Condition>;

/** One join that a condition describes. */
type ConditionJoin = Readonly<{
  key: string;
  table: TableHandle;
  left: boolean;
  on: OnHandle;
}>;

/** What a read says beyond its first table and its reference joins. */
type Listing<Root> = Readonly<{
  alias: string;
  joins: readonly ConditionJoin[];
  wheres: readonly NodeFn<Root, Condition | readonly Condition[]>[];
  group?: NodeFn<Root, readonly Expr<unknown>[]>;
  order?: NodeFn<Root, readonly SqlStatement[]>;
  limit?: number;
}>;

const column = (alias: string, name: string): SqlStatement =>
  sqlName(`${alias}.${name}`);

/** The table under its word. A table that goes by its own name needs no
 *  `AS`. */
const tableAs = (table: TableHandle<string>, alias: string): SqlStatement =>
  alias === table.name
    ? sqlName(table.name)
    : sql`${sqlName(table.name)} AS ${sqlName(alias)}`;

/** The node of `table` under `alias`: one expression for each column. */
const columnsNode = (table: TableHandle<string>, alias: string): Handle =>
  Object.fromEntries(
    table.columns.map(([name]) => [
      fieldName(name),
      fromColumn(column(alias, name), { column: name, table: table.name }),
    ]),
  );

const assertUniqueAlias = (aliases: readonly string[], alias: string): void => {
  if (aliases.includes(alias)) {
    throw new Error(`A read names two tables ${alias}. Give one another word.`);
  }
};

/** Join keys that SQL reads as its own words. */
const SQL_WORDS: ReadonlySet<string> = new Set(["case", "group"]);

/** The word a joined table goes by: its key, or the key with `Row` after it
 *  where SQL reads the key as its own word. */
const wordFor = (key: string): string =>
  SQL_WORDS.has(key) ? `${key}Row` : key;

const joinWord = (left: boolean): SqlStatement =>
  left ? sql`LEFT JOIN` : sql`JOIN`;

/** Copy `parent` with a joined node at `key`. A key that hides a column is
 *  refused. */
const withChild = (parent: Handle, key: string, child: Handle): Handle => {
  if (key in parent) {
    throw new Error(`The join ${key} hides a column or a join of that name.`);
  }
  return { ...parent, [key]: child };
};

type JoinState = { aliases: readonly string[]; node: Handle };

const joinStateCell = (aliases: readonly string[], node: Handle) =>
  stateCell<JoinState>({ aliases, node });

const claimJoinAlias = (state: JoinState, key: string): string => {
  const word = wordFor(key);
  assertUniqueAlias(state.aliases, word);
  return word;
};

/** Join each key of `spec` to the node of `table`, and the joins below it. */
const joinAlong = (
  table: TableHandle<string>,
  alias: string,
  baseNode: Handle,
  spec: Spec,
  underLeft: boolean,
  initialAliases: readonly string[],
  emitPart: (part: SqlStatement) => void,
): JoinState => {
  const state = joinStateCell(initialAliases, baseNode);
  for (const [key, below] of Object.entries(spec)) {
    const isVia = below instanceof Via;
    const reference = isVia
      ? referenceOf(below.table, below.edge)
      : referenceOf(table, key);
    const target = isVia ? below.table : reference.target;
    const left = underLeft || (isVia ? below.left : reference.optional);
    const current = state.get();
    const word = claimJoinAlias(current, key);
    const childBase = columnsNode(target, word);
    const on = isVia
      ? sql`${column(word, reference.column)} = ${column(alias, "id")}`
      : sql`${column(word, "id")} = ${column(alias, reference.column)}`;
    emitPart(sql`${joinWord(left)} ${tableAs(target, word)} ON ${on}`);
    const attached = withChild(current.node, key, childBase);
    // recursion-ignore: bounded by static join spec depth
    const nested = joinAlong(
      target,
      word,
      childBase,
      isVia ? below.spec : below,
      left,
      [...current.aliases, word],
      emitPart,
    );
    state.write({
      aliases: nested.aliases,
      node: { ...attached, [key]: nested.node },
    });
  }
  return state.get();
};

const TABLE_WORD = /\b(?:FROM|JOIN)\s+\w+\s+AS\s+(\w+)/gi;

/** Refuse a statement that names one of this read's tables twice. A read
 *  inside this one that reuses a word hides the outer table, and SQLite then
 *  compares the inner table with itself. */
const refuseHiddenTable = (
  statement: SqlStatement,
  aliases: readonly string[],
): void => {
  const words = [...statement.sql.matchAll(TABLE_WORD)].map(([, matchWord]) =>
    requireValue(matchWord, "table alias match is missing"),
  );
  const hidden = words.find(
    (word, index) => aliases.includes(word) && words.indexOf(word) !== index,
  );
  if (hidden !== undefined) {
    throw new Error(
      `A read inside another names a table ${hidden}, which hides the outer ${hidden}. Use .as() to give one another word.`,
    );
  }
};

const tail = (
  keyword: SqlStatement,
  body: SqlStatement | null,
): SqlStatement => (body === null ? sql`` : sql` ${keyword} ${body}`);

const listOrNull = (
  parts: readonly SqlStatement[] | undefined,
): SqlStatement | null =>
  parts === undefined || parts.length === 0 ? null : sqlCommas(parts);

/** The column `name` of a node. The types refuse a name that is not a
 *  column, so a miss here is a cast that hid one. */
const columnOf = (node: unknown, name: string): Expr<InValue> => {
  const held = (node as Handle)[name];
  if (!isSqlStatement(held)) {
    throw new Error(
      `A match names ${name}, which is not a column of its table.`,
    );
  }
  return valued(held);
};

const held = (node: unknown, match: object): Expr<boolean>[] =>
  matching(bindFirst(columnOf)(node), { ...match });

const asNodeTest = <Root, First>(
  conditions: Where<Root, First>,
): NodeFn<Root, Condition | readonly Condition[]> =>
  typeof conditions === "function"
    ? conditions
    : (node) => held(node, conditions);

const query = <Root, First>(
  table: TableHandle<string>,
  spec: Spec,
  listing: Listing<Root>,
): Query<Root, First> => {
  const next = (change: Partial<Listing<Root>>): Query<Root, First> =>
    // recursion-ignore: fluent builder returns new query on chain
    query(table, spec, { ...listing, ...change });
  const joined = <Wider>(join: ConditionJoin): Query<Wider, First> =>
    // recursion-ignore: fluent builder returns new query on chain
    query<Wider, First>(table, spec, {
      ...(listing as Listing<unknown>),
      joins: [...listing.joins, join],
    });

  /** The node, and everything after the selected columns. */
  const planned = () => {
    const { alias } = listing;
    const state = joinStateCell([alias], columnsNode(table, alias));
    const parts = collectItems<SqlStatement>((emitPart) => {
      emitPart(tableAs(table, alias));
      const initial = state.get();
      state.write(
        joinAlong(
          table,
          alias,
          initial.node,
          spec,
          false,
          initial.aliases,
          emitPart,
        ),
      );
      for (const join of listing.joins) {
        const current = state.get();
        const word = claimJoinAlias(current, join.key);
        const nextNode = withChild(
          current.node,
          join.key,
          columnsNode(join.table, word),
        );
        emitPart(
          sql`${joinWord(join.left)} ${tableAs(join.table, word)} ON ${and(
            join.on(nextNode),
          )}`,
        );
        state.write({
          aliases: [...current.aliases, word],
          node: nextNode,
        });
      }
    });
    const { aliases, node: handle } = state.get();
    const node = handle as Root;
    const conditions = listing.wheres.flatMap((where) => where(node));
    return { aliases, conditions, node, parts };
  };

  /** `SELECT columns FROM …` with every clause the read says. */
  const statement = (columns: (node: Root) => SqlStatement): SqlStatement => {
    const { aliases, conditions, node, parts } = planned();
    const built = sql`SELECT ${columns(node)} FROM ${sqlJoin(
      parts,
      sql` `,
    )}${whereTail(conditions)}${tail(
      sql`GROUP BY`,
      listOrNull(listing.group?.(node)),
    )}${tail(
      sql`ORDER BY`,
      listOrNull(listing.order?.(node)),
    )}${listing.limit === undefined ? sql`` : sql` LIMIT ${listing.limit}`}`;
    refuseHiddenTable(built, aliases);
    return conditions.some(matchesNothing) ? matchingNothing(built) : built;
  };

  /** The statement that reads each picked value under its name. */
  const named = (pick: (node: Root) => Selection): SqlStatement => {
    const picked = stateCell<[string, SqlStatement][]>([]);
    const read = statement((node) =>
      sqlAliased(picked.write(Object.entries(pick(node)))),
    );
    return withSources(read, picked.get());
  };

  return {
    aggregate: (pick) => {
      if (listing.group !== undefined) {
        throw new Error(
          "A grouped read has many rows, so it has no one value.",
        );
      }
      return valued(sql`(${statement(pick)})`);
    },
    as: (alias) => next({ alias }),
    columns: statement,
    count: () =>
      statement(() => sql`COUNT(*) AS count`) as RowsStatement<CountRow>,
    everyColumn: () =>
      named((node) =>
        Object.fromEntries(
          table.columns.map(([column]) => {
            const field = fieldName(column);
            return [field, columnOf(node, field)];
          }),
        ),
      ) as RowsStatement<Picked<First, ColumnOf<First>>>,
    exists: () => wholeCondition(sql`EXISTS (${statement(() => sql`1`)})`),
    groupBy: (group) => next({ group }),
    join: (key, joinedTable, on) =>
      joined({ key, left: false, on: on as OnHandle, table: joinedTable }),
    leftJoin: (key, joinedTable, on) =>
      joined({ key, left: true, on: on as OnHandle, table: joinedTable }),
    limit: (limit) => next({ limit }),
    matchesNothing: () => planned().conditions.some(matchesNothing),
    orderBy: (order) => next({ order }),
    pick: ((...columns: readonly string[]) =>
      named((node) =>
        Object.fromEntries(
          columns.map((column) => [column, columnOf(node, column)]),
        ),
      )) as Query<Root, First>["pick"],
    probe: () => next({ limit: 1 }).columns(() => sql`1`),
    scalar: (pick) => valued(sql`(${statement(pick)})`),
    select: <Picked extends Selection>(pick: (node: Root) => Picked) =>
      named(pick) as RowsStatement<Out<Picked>>,
    sortedBy: (...columns) =>
      next({ order: (node) => columns.map(bindFirst(columnOf)(node)) }),
    values: <Value>(pick: Valued<Root, Value>) =>
      statement(pick) as ValuesStatement<Value>,
    where: (conditions) =>
      next({ wheres: [...listing.wheres, asNodeTest(conditions)] }),
  };
};

/** The node of `table` under `word`, for a statement that the builder does
 *  not write: a UNION, a CTE, or a write. The statement must name the table
 *  `table AS word`. */
export const tableNode = <Name extends TableName>(
  table: TableHandle<Name>,
  word: string,
): Node<Name> => columnsNode(table, word) as Node<Name>;

/** The spec of a read that joins nothing. It names no join, so it fits every
 *  table. */
const NO_JOINS = {} as never;

/** A read of the table under its own word, with no condition yet. */
const bareRead = <Root>(table: TableHandle<string>): Listing<Root> => ({
  alias: table.singular,
  joins: [],
  wheres: [],
});

/** Rows of `table`, joined as `spec` says. */
export const from = <Name extends TableName, const Joined extends Spec = None>(
  table: TableHandle<Name>,
  spec: Joins<Name, Joined> = NO_JOINS,
): Query<Node<Name, Joined>, Node<Name>> => query(table, spec, bareRead(table));

/** A join of the rows of `table` whose reference `edge` points at the parent. */
export const via = <
  Name extends TableName,
  Edge extends ReferenceOf<Name>,
  const Joined extends Spec = None,
>(
  table: TableHandle<Name>,
  edge: Edge,
  spec: Joins<Name, Joined> = NO_JOINS,
): Via<Name, NoInfer<Edge>, NoInfer<Joined>, false> =>
  new Via(table, edge, spec, false);
