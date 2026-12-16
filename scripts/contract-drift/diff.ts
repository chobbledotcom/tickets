/** The semantic diff between two contract dumps: which machine moves,
 * money flags, and declared moves tables changed. Pure data in, report
 * lines out, so the tests pin every change kind. */

import { mapNotNullish, unique } from "#fp";
import { ownValue } from "#scripts/fp.ts";
import {
  type Contracts,
  type DumpedDeclaredMoves,
  type DumpedMachine,
  type DumpedMoveCell,
  sortedStrings,
} from "./dump.ts";

/** One event's row in one state: who fires it, and every node it can land
 * on (a split cell lands on more than one). */
type EdgeRow = { actor: string; targets: Set<string> };

/** Which side of a pair a line reports: what the base had and this tree
 * lost, or the other way round. */
type DriftSide = "-" | "+";

/** The words each side's state line carries. */
const STATE_WORD: Readonly<Record<DriftSide, string>> = {
  "-": "state removed",
  "+": "state added",
};

/** One machine's two sides: what the base held, and what this tree holds. */
type MachinePair = {
  readonly after: DumpedMachine;
  readonly before: DumpedMachine;
  readonly id: string;
};

/** The word each side's money line carries. */
const MONEY_WORD: Readonly<Record<DriftSide, string>> = {
  "-": "stops moving money",
  "+": "moves money",
};

const EMPTY_ROWS: ReadonlyMap<string, EdgeRow> = new Map();

/** One machine's rows: state → event → its row. */
const edgeRows = (
  machine: DumpedMachine,
): ReadonlyMap<string, ReadonlyMap<string, EdgeRow>> =>
  new Map(
    Object.entries(machine.edges).map(([from, edges]) => [
      from,
      new Map(
        [...Map.groupBy(edges, (edge) => edge.event)].map(([event, group]) => [
          event,
          {
            actor: group[0]!.actor,
            targets: new Set(group.map((edge) => edge.to)),
          },
        ]),
      ),
    ]),
  );

/** The move lines for one event's targets. The sign and verb name what
 * happened; the rest names where. */
const moveLines =
  (sign: DriftSide, verb: string) =>
  (where: string, event: string, targets: ReadonlySet<string>): string[] =>
    [...targets].map(
      (to) => `${sign} move ${verb}: ${where} --${event}--> ${to}`,
    );

const refusedLines = moveLines("-", "refused");
const allowedLines = moveLines("+", "allowed");

/** The targets one side holds and the other does not. */
const onlyIn = (
  values: ReadonlySet<string>,
  other: ReadonlySet<string>,
): ReadonlySet<string> =>
  new Set([...values].filter((value) => !other.has(value)));

/** The lines for one event both sides hold: the actor first, then each
 * target that changed. */
const sharedEventDrift = (
  where: string,
  event: string,
  row: EdgeRow,
  next: EdgeRow,
): string[] => {
  const changedTargets = [
    ...refusedLines(where, event, onlyIn(row.targets, next.targets)),
    ...allowedLines(where, event, onlyIn(next.targets, row.targets)),
  ];
  if (row.actor === next.actor) return changedTargets;
  return [
    `~ actor changed: ${where} --${event}--> now ${next.actor} (was ${row.actor})`,
    ...changedTargets,
  ];
};

/** The lines for one state: what the base allowed and this tree changed,
 * then what only this tree allows. */
const stateDrift = (
  where: string,
  before: ReadonlyMap<string, EdgeRow>,
  after: ReadonlyMap<string, EdgeRow>,
): string[] => [
  ...[...before].flatMap(([event, row]) => {
    const next = after.get(event);
    return next === undefined
      ? refusedLines(where, event, row.targets)
      : sharedEventDrift(where, event, row, next);
  }),
  ...[...after].flatMap(([event, row]) =>
    before.has(event) ? [] : allowedLines(where, event, row.targets),
  ),
];

/** The removals then the additions between two lists, compared by key.
 * One helper behind the states, money flags, and seam lines, so no two of
 * them can drift apart. */
const driftBetween = <Item>(
  before: readonly Item[],
  after: readonly Item[],
  keyOf: (item: Item) => string,
  lineFor: (side: DriftSide, item: Item) => string,
): string[] => {
  const beforeKeys = new Set(before.map(keyOf));
  const afterKeys = new Set(after.map(keyOf));
  return [
    ...before
      .filter((item) => !afterKeys.has(keyOf(item)))
      .map((item) => lineFor("-", item)),
    ...after
      .filter((item) => !beforeKeys.has(keyOf(item)))
      .map((item) => lineFor("+", item)),
  ];
};

/** One machine's drift for one field: both sides read the same field, and
 * the field's own differ compares them. */
const fieldDrift =
  <View>(
    viewOf: (machine: DumpedMachine) => View,
    drift: (before: View, after: View, id: string) => string[],
  ) =>
  ({ after, before, id }: MachinePair): string[] =>
    drift(viewOf(before), viewOf(after), id);

/** The lines for one machine's moves. */
const edgeDrift = fieldDrift(edgeRows, (rowsBefore, rowsAfter, id) =>
  sortedStrings([
    ...unique([...rowsBefore.keys(), ...rowsAfter.keys()]),
  ]).flatMap((from) =>
    stateDrift(
      `${id}.${from}`,
      rowsBefore.get(from) ?? EMPTY_ROWS,
      rowsAfter.get(from) ?? EMPTY_ROWS,
    ),
  ),
);

/** The lines for one node's declared cells: base cells first, then new head cells. */
const nodeCellDrift = (
  where: string,
  beforeCells: Record<string, DumpedMoveCell> | undefined,
  afterCells: Record<string, DumpedMoveCell> | undefined,
): string[] => [
  ...mapNotNullish(([event, beforeCell]: [string, DumpedMoveCell]) =>
    declaredCellDrift(where, event, beforeCell, ownValue(afterCells, event)),
  )(Object.entries(beforeCells ?? {})),
  ...Object.entries(afterCells ?? {}).flatMap(([event, afterCell]) =>
    ownValue(beforeCells, event) !== undefined
      ? []
      : [allowedCellLine(where, event, afterCell)],
  ),
];

/** The lines for the cells two present tables hold: each node in key
 * order, then within a node the base table's cells first (each refusal
 * and retarget), then the head table's new cells (each allowance). The
 * dump sorts both tables' keys. */
const cellDrift = (
  id: string,
  beforeTable: DumpedDeclaredMoves,
  afterTable: DumpedDeclaredMoves,
): string[] =>
  sortedStrings(
    unique([...Object.keys(beforeTable), ...Object.keys(afterTable)]),
  ).flatMap((node) =>
    nodeCellDrift(
      `${id}.${node}`,
      ownValue(beforeTable, node),
      ownValue(afterTable, node),
    ),
  );

/** The lines for one machine's declared table: the table itself appearing
 * or leaving, then each cell that changed. */
const declaredDrift = fieldDrift(
  (machine) => machine.declaredMoves,
  (beforeTable, afterTable, id) => {
    if (beforeTable === undefined && afterTable === undefined) return [];
    if (beforeTable === undefined) {
      return [`+ declared moves table added: ${id}`];
    }
    if (afterTable === undefined) {
      return [`- declared moves table removed: ${id}`];
    }
    return cellDrift(id, beforeTable, afterTable);
  },
);

/** How one declared cell reads in a report: a plain cell names its landing
 * node; a split names the node each stored shape lands on. */
const cellWord = (cell: DumpedMoveCell): string => {
  if (typeof cell === "string") return cell;
  const shapes = Object.entries(cell.perRep)
    .map(([shape, to]) => `${shape}: ${to}`)
    .toSorted()
    .join(", ");
  return `perRep {${shapes}}`;
};

/** The line one cell the base table holds earns, or undefined when the
 * cell stayed: a cell the head table dropped is a refused move, and a
 * cell the head table moved names its retarget. */
const declaredCellDrift = (
  where: string,
  event: string,
  beforeCell: DumpedMoveCell,
  afterCell: DumpedMoveCell | undefined,
): string | undefined => {
  const route = `${where} --${event}-->`;
  if (afterCell === undefined) {
    return `- declared move refused: ${route} ${cellWord(beforeCell)}`;
  }
  const was = cellWord(beforeCell);
  const now = cellWord(afterCell);
  if (was === now) return;
  return `~ declared move retargeted: ${route} now ${now} (was ${was})`;
};

/** The line one cell only the head table holds earns. */
const allowedCellLine = (
  where: string,
  event: string,
  afterCell: DumpedMoveCell,
): string =>
  `+ declared move allowed: ${where} --${event}--> ${cellWord(afterCell)}`;

/** The lines for one string list both machines hold, worded by `word`. */
const listDrift = (
  pair: MachinePair,
  list: (machine: DumpedMachine) => readonly string[],
  word: Readonly<Record<DriftSide, string>>,
): string[] => {
  const { after, before, id } = pair;
  return driftBetween(
    list(before),
    list(after),
    (value) => value,
    (side, item) => `${side} ${word[side]}: ${id}.${item}`,
  );
};

const machineDriftLines = (
  id: string,
  before: DumpedMachine | undefined,
  after: DumpedMachine | undefined,
): string[] => {
  if (before === undefined) return [`+ machine added: ${id}`];
  if (after === undefined) return [`- machine removed: ${id}`];
  const pair: MachinePair = { after, before, id };
  return [
    ...listDrift(pair, (machine) => machine.states, STATE_WORD),
    ...(before.start !== after.start
      ? [`~ start moved: ${id}.${after.start} (was ${before.start})`]
      : []),
    ...edgeDrift(pair),
    ...declaredDrift(pair),
    ...listDrift(pair, (machine) => machine.moneyEvents, MONEY_WORD),
  ];
};

/** Every semantic change between two contract dumps, one line per change. */
export const driftLines = (base: Contracts, head: Contracts): string[] =>
  sortedStrings([
    ...unique([...Object.keys(base.machines), ...Object.keys(head.machines)]),
  ]).flatMap((id) =>
    machineDriftLines(
      id,
      ownValue(base.machines, id),
      ownValue(head.machines, id),
    ),
  );

/** The whole report: the header names the base ref, then one line per
 * change, or the clean sentence when nothing moved. */
export const formatDrift = (
  base: Contracts,
  head: Contracts,
  baseRef: string,
): string => {
  const lines = driftLines(base, head);
  if (lines.length === 0) return `No contract drift against ${baseRef}.`;
  return `Contract drift against ${baseRef}: ${lines.length} change(s)\n\n${lines.join(
    "\n",
  )}`;
};
