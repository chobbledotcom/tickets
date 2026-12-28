/** One round trip per set of independent reads. Each read owns its cache. */

import type { ResultSet } from "@libsql/client";
import {
  execute,
  executeBatchWithResults,
  queryAll,
  queryBatch,
  resultRows,
} from "#db/client.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import type { Read, RowsStatement, SqlStatement } from "#db/sql.ts";
import { identity, mapNotNullish, mapParallel } from "#fp";
import { stateCell } from "#shared/fp-cells.ts";
import type { RequestCollectionCache } from "#shared/request-cache.ts";
import { requireValue } from "#shared/required-value.ts";

/** One cached read that can take its answer from a shared batch. */
export type FillableRead = {
  readonly statement: SqlStatement;
  /** A cache refill after a write must not read a stale replica. */
  readonly needsPrimary?: (() => boolean) | undefined;
  readonly run: () => Promise<void>;
  /** Put this answer into the read's request cache. */
  readonly prime: (result: ResultSet) => void;
};

/** Keep the row type of a read when it joins a batch. */
export const fillRows = <Row>(
  statement: Read<Row>,
  prime: (rows: Row[]) => void,
  needsPrimary?: () => boolean,
): FillableRead => ({
  needsPrimary,
  prime: (result) => prime(resultRows<Row>(result)),
  run: async () => prime(await queryAll<Row>(statement)),
  statement,
});

/** A batch must honour the same post-write window as a direct cache read. */
export const fillCache = <Row>(
  statement: Read<Row>,
  cache: Pick<RequestCollectionCache<Row>, "prime" | "needsPrimary">,
) => fillRows(statement, cache.prime, cache.needsPrimary);

/** Apply the projection after the whole batch has its answers. */
export const projectPageRows = <Row, Value>(
  statement: RowsStatement<Row> | null,
  project: (rows: Row[]) => Value,
  needsPrimary?: () => boolean,
) => {
  const rows = stateCell<Row[] | null>(statement ? null : []);
  return {
    reads: statement
      ? [fillRows<Row>(statement, rows.write, needsPrimary)]
      : [],
    rows: () => project(requireValue(rows.get(), "Page read went unanswered")),
  };
};

/** Keep the order in which the query returns the selected ids. */
export const pageIds = (statement: RowsStatement<{ id: number }>) =>
  projectPageRows(statement, (rows) => rows.map((row) => row.id));

const existsPart = (
  statement: SqlStatement,
  needsPrimary?: () => boolean,
): PagePart<boolean> =>
  projectPageRows(
    statement as RowsStatement<Record<string, unknown>>,
    (rows) => rows.length > 0,
    needsPrimary,
  );

/** True when a probe statement returns at least one row. */
export const pageExists = (statement: SqlStatement): PagePart<boolean> =>
  existsPart(statement);

/** Omit the statement for a hidden section. */
export const pageRows = <Row>(
  statement: RowsStatement<Row> | null,
  needsPrimary?: () => boolean,
) => projectPageRows(statement, identity<Row[]>, needsPrimary);

const requirePrimary = () => true;

/** Keep the whole batch on the primary when a panel needs current rows. */
export const primaryPageRows = <Row>(statement: RowsStatement<Row> | null) =>
  pageRows(statement, requirePrimary);

/** Check row presence on the primary inside a shared batch. */
export const primaryPageExists = (statement: SqlStatement): PagePart<boolean> =>
  existsPart(statement, requirePrimary);

/** Each part owns its statements and the value it supplies to the page.
 * Independent work such as a cached category lookup can run beside the batch. */
export type PagePart<Value> = {
  reads: readonly FillableRead[];
  alongside?: Promise<unknown> | undefined;
  rows: () => Value | Promise<Value>;
};

/** The page already knows the answer. */
export const knownPart = <Value>(value: Value): PagePart<Value> => ({
  reads: [],
  rows: () => value,
});

/** Fill the request cache before the page asks it for the result. */
export const cachedPart = <Value>(
  reads: readonly FillableRead[],
  rows: () => Value | Promise<Value>,
  alongside?: Promise<unknown>,
): PagePart<Value> => ({ alongside, reads, rows });

/** Skip the read when the request cache already holds rows or a pending read. */
export const cachedReadPart = <Row>(
  statement: Read<Row>,
  cache: RequestCollectionCache<Row> & {
    readonly peek: () => Row[] | Promise<Row[]> | undefined;
  },
): PagePart<Row[]> => {
  const hit = cache.peek();
  return hit !== undefined
    ? { reads: [], rows: () => hit }
    : cachedPart([fillCache(statement, cache)], cache.getAll);
};

/** Skip building a part when its feature or branch is off. */
export const whenPart = <Value, Fallback>(
  condition: boolean,
  build: () => PagePart<Value>,
  fallback: Fallback,
): PagePart<Value | Fallback> => (condition ? build() : knownPart(fallback));

type PageValues<Parts extends Record<string, PagePart<unknown>>> = {
  [Name in keyof Parts]: Awaited<ReturnType<Parts[Name]["rows"]>>;
};

const pageValue = async ([name, part]: [string, PagePart<unknown>]) =>
  [name, await part.rows()] as const;

/** Change the result of one part without a new batch or a record wrapper. */
export const projectPart = <Input, Value>(
  part: PagePart<Input>,
  project: (input: Input) => Value | Promise<Value>,
): PagePart<Value> => ({
  ...part,
  rows: async () => project(await part.rows()),
});

/** Force every read in a part to hit the primary. */
export const primaryPart = <Value>(part: PagePart<Value>): PagePart<Value> => ({
  ...part,
  reads: part.reads.map((read) => ({ ...read, needsPrimary: requirePrimary })),
});

/** Attach independent work to a part without overwriting inner `alongside`. */
export const withAlongside = <Value>(
  part: PagePart<Value>,
  pending: Promise<unknown>,
): PagePart<Value> => ({
  ...part,
  alongside: part.alongside ? Promise.all([part.alongside, pending]) : pending,
});

/** A group contributes its reads to the outer batch. Only the outer page
 * starts a database call. Omit `project` to return the combined record. */
export function combinePageParts<
  Parts extends Record<string, PagePart<unknown>>,
>(parts: Parts): PagePart<PageValues<Parts>>;
export function combinePageParts<
  Parts extends Record<string, PagePart<unknown>>,
  Value,
>(
  parts: Parts,
  project: (values: PageValues<Parts>) => Value | Promise<Value>,
): PagePart<Value>;
export function combinePageParts<
  Parts extends Record<string, PagePart<unknown>>,
  Value,
>(
  parts: Parts,
  project?: (values: PageValues<Parts>) => Value | Promise<Value>,
): PagePart<Value | PageValues<Parts>> {
  const entries = Object.entries(parts);
  const pending = mapNotNullish(
    ([, part]: [string, PagePart<unknown>]) => part.alongside,
  )(entries);
  return {
    alongside: pending.length ? Promise.all(pending) : undefined,
    reads: entries.flatMap(([, part]) => part.reads),
    rows: async () => {
      const values = Object.fromEntries(
        await mapParallel(pageValue)(entries),
      ) as PageValues<Parts>;
      return project ? project(values) : values;
    },
  };
}

const completePage = async <Value>(
  part: PagePart<Value>,
  fill: () => Promise<void>,
): Promise<Awaited<Value>> => {
  await Promise.all([fill(), part.alongside]);
  return await part.rows();
};

const fillWithPrimaryPolicy = (reads: readonly FillableRead[]) =>
  reads.some((read) => read.needsPrimary?.())
    ? runWithPrimaryReads(() => fillTogether(reads))
    : fillTogether(reads);

/** Run primary and secondary parts in one batch, then check the primary row
 * before reading secondary results. Secondary rows never run on a miss. */
export const readWhenPresent = async <
  Primary,
  Parts extends Record<string, PagePart<unknown>>,
>(
  primary: PagePart<Primary | null>,
  parts: Parts,
  accept?: (value: Primary) => boolean,
): Promise<({ readonly primary: Primary } & PageValues<Parts>) | null> => {
  const secondaries = combinePageParts(parts);
  const pending = mapNotNullish((part: PagePart<unknown>) => part.alongside)([
    primary,
    secondaries,
  ]);
  await Promise.all([
    fillWithPrimaryPolicy([...primary.reads, ...secondaries.reads]),
    ...(pending.length ? [Promise.all(pending)] : []),
  ]);
  const found = await primary.rows();
  if (found === null || (accept !== undefined && !accept(found))) return null;
  return {
    ...(await secondaries.rows()),
    primary: found,
  };
};

/** Run a single part in one batch. */
export const readPart = <Value>(
  part: PagePart<Value>,
): Promise<Awaited<Value>> =>
  completePage(part, () => fillWithPrimaryPolicy(part.reads));

/** One batch per set of known inputs. Keep each result under its name. */
export const readPage = <Parts extends Record<string, PagePart<unknown>>>(
  parts: Parts,
): Promise<PageValues<Parts>> => readPart(combinePageParts(parts));

/** Read the page's parts and run one write in the same primary batch. */
export const readPageWithStatement = <
  Parts extends Record<string, PagePart<unknown>>,
>(
  parts: Parts,
  statement: SqlStatement,
): Promise<PageValues<Parts>> => {
  const combined = combinePageParts(parts);
  const grouped = groupReads(combined.reads);
  const fill = async () => {
    if (!grouped.length) {
      await execute(statement);
      return;
    }
    const results = await executeBatchWithResults([
      ...grouped.map((group) => group.statement),
      statement,
    ]);
    primeGroups(grouped, results);
  };
  return completePage(combined, fill);
};

type GroupedRead = {
  readonly listeners: readonly FillableRead[];
  readonly statement: SqlStatement;
};

/** Collapse identical SQL+args inside one batch so duplicate parts query once. */
const groupReads = (reads: readonly FillableRead[]): GroupedRead[] => {
  const byQuery = Map.groupBy(reads, (read) =>
    JSON.stringify([read.statement.sql, read.statement.args]),
  );
  return [...byQuery.values()].map((listeners) => ({
    listeners,
    statement: requireValue(listeners[0], "Read group is empty").statement,
  }));
};

const primeGroups = (
  groups: readonly GroupedRead[],
  results: readonly ResultSet[],
): void => {
  for (const [index, group] of groups.entries()) {
    const result = requireValue(
      results[index],
      `Batched read ${index} went unanswered`,
    );
    for (const listener of group.listeners) listener.prime(result);
  }
};

/** Answer every unique read in one round trip, then prime every listener. */
const fillTogether = async (reads: readonly FillableRead[]): Promise<void> => {
  const grouped = groupReads(reads);
  const [first] = grouped;
  if (!first) return;
  if (grouped.length === 1 && first.listeners.length === 1) {
    return requireValue(first.listeners[0], "Read group is empty").run();
  }
  const results = await queryBatch(grouped.map(({ statement }) => statement));
  primeGroups(grouped, results);
};
