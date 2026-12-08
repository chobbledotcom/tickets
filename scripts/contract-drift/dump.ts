/** The declared contracts this repository pins in code, as one plain JSON
 * shape: every state machine's states, moves, and money flags. `deno task
 * contract:diff` dumps this shape from the head and from a base worktree,
 * then reports the semantic changes.
 *
 * This module also runs inside the base worktree, which holds an older
 * tree. Each machine's events and declared table load lazily, per machine
 * the LOCAL atlas lists: a machine that only the head has never loads
 * here, so a branch that adds a machine still gets its base dump. A table
 * module the tree does not have reads back as no table, which the differ
 * reports as an added table. Every module this file imports must also
 * exist in that older tree, so it imports no helper that a branch adds.
 * It imports nothing from `#scripts`. */

import * as v from "valibot";
import { sort } from "#fp";
import { SCHEMA_ATLAS_MACHINES } from "#shared/schema-atlas/index.ts";
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";

/** One way a stored record can move, as the drift report names it. */
/* jscpd:ignore-start -- static Valibot edge schema, not code */
export const DumpedEdgeSchema = v.object({
  actor: v.string(),
  event: v.string(),
  to: v.string(),
});
export type DumpedEdge = v.InferOutput<typeof DumpedEdgeSchema>;
/* jscpd:ignore-end */

/** One declared cell: the node one event must land on, or a node per
 * stored shape when capability rules split the outcome. */
export const DumpedMoveCellSchema = v.union([
  v.string(),
  v.object({ perRep: v.record(v.string(), v.string()) }),
]);
export type DumpedMoveCell = v.InferOutput<typeof DumpedMoveCellSchema>;

/** One machine's declared table: for each node, the events that must move
 * it and where to. A cell the table leaves out is a declared refusal. */
export const DumpedDeclaredMovesSchema = v.record(
  v.string(),
  v.record(v.string(), DumpedMoveCellSchema),
);
export type DumpedDeclaredMoves = v.InferOutput<
  typeof DumpedDeclaredMovesSchema
>;

/** One machine's contract: its states, its start, the moves its real
 * transitions prove, the table that declares them, and the events that
 * send money. */
export const DumpedMachineSchema = v.object({
  declaredMoves: v.optional(DumpedDeclaredMovesSchema),
  edges: v.record(v.string(), v.array(DumpedEdgeSchema)),
  moneyEvents: v.array(v.string()),
  start: v.string(),
  states: v.array(v.string()),
});
export type DumpedMachine = v.InferOutput<typeof DumpedMachineSchema>;

/** Every declared contract in one shape, so two checkouts can diff. */
export const ContractsSchema = v.object({
  machines: v.record(v.string(), DumpedMachineSchema),
});
export type Contracts = v.InferOutput<typeof ContractsSchema>;

/** The events whose label keys name a machine's edges, by machine id. */
type MachineEvents = readonly {
  readonly id: string;
  readonly labelKey: string;
  readonly movesMoney: boolean;
}[];

/** One machine's declared table, validated into the dump's shape, or
 * undefined when the module that holds it does not exist in this tree: a
 * branch can introduce a table the base never had, and the base dump then
 * reports no table, which the differ reports as an added table. The loader
 * that imports the table hands over its specifier, and only an error that
 * names that module reads as no table — a missing import one level deeper
 * stops the dump, because it is a break, not an absent table (issue
 * #2740). Any other failure stops the dump. */
export const declaredTableOrNone = async (
  machineId: string,
  load: () => unknown,
  tableModuleSpecifier?: string,
): Promise<DumpedDeclaredMoves | undefined> => {
  let table: unknown;
  try {
    table = await load();
  } catch (error) {
    // The error quotes the module bare ("#test/…") or resolved
    // ("file:///…/test/…"); both carry the path without the "#".
    const missingTableModule =
      tableModuleSpecifier !== undefined &&
      error instanceof TypeError &&
      /module not found/i.test(error.message) &&
      error.message.includes(tableModuleSpecifier.replace(/^#/, ""));
    if (!missingTableModule) {
      throw error;
    }
    return;
  }
  return parseOrThrow(
    DumpedDeclaredMovesSchema,
    table,
    () =>
      new Error(
        `Machine ${machineId}'s declared table is not the dumped shape`,
      ),
  );
};

/** One machine's declared contract pieces: its events beside its declared
 * table. */
type MachineContract = {
  declaredMoves: DumpedDeclaredMoves | undefined;
  events: MachineEvents;
};

type MachineLoader = () => Promise<MachineContract>;

/** One machine's declared contract: its events beside its declared table,
 * the table read through the dump's own validator. A table that comes from
 * its own module carries that module's specifier, so a not-found error can
 * be matched against the module it names. */
const machineContract = async (
  machineId: string,
  events: MachineEvents,
  table: () => unknown,
  tableModuleSpecifier?: string,
): Promise<MachineContract> => ({
  declaredMoves: await declaredTableOrNone(
    machineId,
    table,
    tableModuleSpecifier,
  ),
  events,
});

/** Loads a machine whose events and declared table its own spec module
 * exports under the given keys. The dump's test pins every machine, so a
 * wrong key fails the suite instead of shipping a silent gap. */
const ownMachineLoader =
  (
    machineId: string,
    eventsKey: string,
    movesKey: string,
    specifier: string,
  ): MachineLoader =>
  () =>
    import(specifier).then((module: Record<string, unknown>) =>
      machineContract(
        machineId,
        module[eventsKey] as MachineEvents,
        () => module[movesKey],
      ),
    );

/** Loads a machine whose declared table lives in a test moves module. The
 * call sites keep literal imports — the base-dump child resolves a variable
 * specifier only with read permission it does not hold (issue #2740) — so
 * this helper owns the shape the call sites would otherwise repeat. */
const expectedMovesLoader =
  (
    machineId: string,
    events: () => Promise<MachineEvents>,
    moves: () => Promise<{ EXPECTED_MOVES: unknown }>,
    movesModule: string,
  ): MachineLoader =>
  async () =>
    machineContract(
      machineId,
      await events(),
      async () => (await moves()).EXPECTED_MOVES,
      movesModule,
    );

/** Read events and moves from a machine module: either from the named
 *  machine object, or from the older top-level pair in a base worktree. */
export const machinePairFrom = (
  module: Record<string, unknown>,
  machineKey: string,
  legacy?: readonly [eventsKey: string, movesKey: string],
): { events: MachineEvents; moves: unknown } => {
  const machine = module[machineKey] as
    | { events: MachineEvents; moves: unknown }
    | undefined;
  if (machine !== undefined) return machine;
  if (legacy === undefined) {
    throw new Error(`The machine module exports no ${machineKey}`);
  }
  const [eventsKey, movesKey] = legacy;
  return {
    events: module[eventsKey] as MachineEvents,
    moves: module[movesKey],
  };
};

/** Loads a status machine whose events and moves live on one exported
 *  machine object, with an optional legacy pair for base worktrees. */
const statusMachineLoader =
  (
    machineId: string,
    machineKey: string,
    specifier: string,
    legacy?: readonly [eventsKey: string, movesKey: string],
  ): MachineLoader =>
  async () => {
    const module = (await import(specifier)) as Record<string, unknown>;
    const { events, moves } = machinePairFrom(module, machineKey, legacy);
    return machineContract(machineId, events, () => moves);
  };

/* jscpd:ignore-start -- static machine-loader registry, not code */
const MACHINE_LOADERS: Readonly<Record<string, MachineLoader>> = {
  refund: ownMachineLoader(
    "refund",
    "REFUND_EVENTS",
    "EXPECTED_MOVES",
    "#payment/refund-machine-spec.ts",
  ),
  review: expectedMovesLoader(
    "review",
    async () => (await import("#payment/review-machine-spec.ts")).REVIEW_EVENTS,
    () => import("#test/shared/payment/review-machine-spec/expected-moves.ts"),
    "#test/shared/payment/review-machine-spec/expected-moves.ts",
  ),
  row: expectedMovesLoader(
    "row",
    async () => (await import("#payment/row-machine-spec.ts")).ROW_EVENTS,
    () => import("#test/shared/payment/row-machine-spec/expected-moves.ts"),
    "#test/shared/payment/row-machine-spec/expected-moves.ts",
  ),
  square_link_ends: ownMachineLoader(
    "square_link_ends",
    "LINK_END_EVENTS",
    "LINK_END_MOVES",
    "#payment/square-link-end-machine-spec.ts",
  ),
  stock_items: statusMachineLoader(
    "stock_items",
    "STOCK_ITEM_MACHINE",
    "#shared/stock/machines.ts",
  ),
  stock_locations: statusMachineLoader(
    "stock_locations",
    "STOCK_LOCATION_MACHINE",
    "#shared/stock/machines.ts",
    ["STOCK_LOCATION_EVENTS", "STOCK_LOCATION_MOVES"],
  ),
  sumup_recovery: ownMachineLoader(
    "sumup_recovery",
    "RECOVERY_EVENTS",
    "RECOVERY_MOVES",
    "#payment/sumup-recovery-machine-spec.ts",
  ),
  vat: expectedMovesLoader(
    "vat",
    async () => (await import("#shared/tax/machine-spec.ts")).TAX_EVENTS,
    () => import("#test/shared/tax/machine-spec/expected-moves.ts"),
    "#test/shared/tax/machine-spec/expected-moves.ts",
  ),
};
/* jscpd:ignore-end */

/** Sorted copy, so one dump of one tree is always the same JSON. */
export const sortedStrings = (values: readonly string[]): string[] =>
  [...values].sort();

/** The entries of one record in the key order sortedStrings gives, so one
 * tree always dumps the same JSON. It sorts with the `#fp` `sort` because
 * the base worktree runs this file against an older tree. */
const sortedEntries = <Value>(entries: [string, Value][]): [string, Value][] =>
  sort(([left]: [string, Value], [right]: [string, Value]) =>
    left < right ? -1 : 1,
  )(entries);

/** The event id behind one edge label. An edge without an event is a
 * declaration gap, so the dump stops rather than guess. */
const eventIdFor = (events: MachineEvents, labelKey: string): string => {
  const event = events.find((candidate) => candidate.labelKey === labelKey);
  if (event === undefined) {
    throw new Error(`No machine event carries the label key ${labelKey}`);
  }
  return event.id;
};

/** One machine's contract, folded from its atlas entry, its events, and
 * its declared table. */
export const dumpMachine = (
  machine: AtlasMachine,
  events: MachineEvents,
  declaredMoves?: DumpedDeclaredMoves | undefined,
): DumpedMachine => {
  const startStates = machine.states.filter((state) => state.start === true);
  const start = startStates[0];
  if (start === undefined || startStates.length !== 1) {
    throw new Error(`Machine ${machine.id} must declare exactly one start`);
  }
  const edges: Record<string, DumpedEdge[]> = {};
  for (const state of machine.states) {
    edges[state.id] = state.edges.map((edge) => ({
      actor: edge.actor,
      event: eventIdFor(events, edge.labelKey),
      to: edge.to,
    }));
  }
  const dumped: DumpedMachine = {
    edges,
    moneyEvents: sortedStrings(
      events.filter((event) => event.movesMoney).map((event) => event.id),
    ),
    start: start.id,
    states: sortedStrings(machine.states.map((state) => state.id)),
  };
  if (declaredMoves !== undefined) {
    dumped.declaredMoves = sortedDeclaredMoves(declaredMoves);
  }
  return dumped;
};

/** The declared table with its nodes, events, and split shapes in sorted
 * key order, so one tree always dumps the same JSON. */
const sortedDeclaredMoves = (
  table: DumpedDeclaredMoves,
): DumpedDeclaredMoves => {
  const moves: DumpedDeclaredMoves = {};
  for (const [node, cells] of sortedEntries(Object.entries(table))) {
    const sorted: Record<string, DumpedMoveCell> = {};
    for (const [event, cell] of sortedEntries(Object.entries(cells))) {
      sorted[event] =
        typeof cell === "string"
          ? cell
          : {
              perRep: Object.fromEntries(
                sortedEntries(Object.entries(cell.perRep)),
              ),
            };
    }
    moves[node] = sorted;
  }
  return moves;
};

/** The events and declared table of one machine this tree's atlas lists.
 * A machine without a loader stops the dump: its contract is unknown. */
const loadMachine = (machineId: string): Promise<MachineContract> => {
  const loader = MACHINE_LOADERS[machineId];
  if (loader === undefined) {
    throw new Error(
      `Machine ${machineId} joined the atlas; the drift dump must learn its events and declared moves`,
    );
  }
  return loader();
};

/** Fold atlas machines into contracts. */
export const contractsFromAtlas = async (
  machines: readonly AtlasMachine[],
): Promise<Contracts> => {
  const dumped: Record<string, DumpedMachine> = {};
  for (const machine of machines) {
    const { declaredMoves, events } = await loadMachine(machine.id);
    dumped[machine.id] = dumpMachine(machine, events, declaredMoves);
  }
  return {
    machines: dumped,
  };
};

/** This checkout's declared contracts. */
export const currentContracts = (): Promise<Contracts> =>
  contractsFromAtlas(SCHEMA_ATLAS_MACHINES);
