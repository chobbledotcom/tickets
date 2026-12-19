import { mapValues } from "@std/collections/map-values";
import { zip } from "@std/collections/zip";
import { executeReturningRow } from "#db/client.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  deleteStockItem,
  stockItemWrites,
  transitionStockItem,
} from "#db/stock/items.ts";
import { update } from "#db/write.ts";
import { lazyRef, mapSequential, once } from "#fp";
import {
  type TlaFact,
  type TlaRecordSchema,
  tlaRecordModuleFor,
} from "#scripts/verify-models/data.ts";
import {
  addItem,
  addLocation,
  commandSides,
  itemForm,
  type ModelWriteResult,
  withStockDb,
  writeOutcome,
} from "#scripts/verify-models/stock/fixtures.ts";
import { linkItemState } from "#scripts/verify-models/stock/listing-facts.ts";
import { requireValue } from "#shared/required-value.ts";
import { okResult, type Result } from "#shared/result.ts";
import type { StockItemStatus } from "#shared/stock/machines.ts";

/** Create one site location and its starting stock items (`A`, `B`, ...) for
 *  a stock relationship model fixture. */
export const prepareStockItems = async (
  modes: readonly ("bulk" | "unit")[],
): Promise<{
  readonly home: number;
  readonly itemId: (id: number) => number;
  readonly items: readonly number[];
}> => {
  const home = await addLocation("SITE", "");
  const created = await mapSequential(
    async ([sku, trackingMode]: readonly [string, "bulk" | "unit"]) =>
      (await addItem(sku, home.id, { trackingMode })).id,
  )(zip(["A", "B", "C"], modes));
  const items = [0, ...created];
  return {
    home: home.id,
    itemId: (id: number) =>
      id === 0 ? 0 : requireValue(items[id], `Missing fixture item ${id}`),
    items,
  };
};

/** Query the item columns read by stock relationship models. */
const linkItemsQuery = () =>
  from(tables.stock_items).pick("id", "status", "trackingMode", "revision");

type LinkItemRow = {
  readonly id: number;
  readonly revision: number;
  readonly status: StockItemStatus;
  readonly trackingMode: "bulk" | "unit";
};

/** Resolve item states and revisions for a 1-indexed fixture item tuple. */
const itemLookup = <Id extends number>(
  items: readonly LinkItemRow[],
  ids: readonly number[],
) => {
  const rowOf = (id: Id) => items.find((row) => row.id === ids[id]);
  return {
    revision: (id: Id) => rowOf(id)?.revision ?? 0,
    stateOf: (id: Id) => linkItemState(rowOf(id)),
  };
};

/** Read the fixture's stock items together with model-specific tables in one
 *  primary batch and resolve item states and revisions. */
export const readItemsAnd = async <const Extra extends readonly SqlStatement[]>(
  ids: readonly number[],
  extra: Extra,
) => {
  const [items, ...rows] = await readBatchPrimary([linkItemsQuery(), ...extra]);
  return {
    ...itemLookup<number>(items, ids),
    rows,
  };
};

/** Find the stored link row matching two numeric endpoint columns. */
export const findLinkPair = <
  Row extends Record<string, unknown>,
  LeftKey extends keyof Row,
  RightKey extends keyof Row,
>(
  rows: readonly Row[],
  leftKey: LeftKey,
  rightKey: RightKey,
  leftId: number,
  rightId: number,
): Row | undefined =>
  rows.find((row) => row[leftKey] === leftId && row[rightKey] === rightId);

export type ItemEndpointAction =
  | "deleteItem"
  | "retire"
  | "setBulk"
  | "setUnit";

/** Run an item-side command shared by stock relationship models. When
 *  `forceRetire` is true, bypass the link guard on the isolated database. */
export const sendItemEndpoint = async (
  action: ItemEndpointAction,
  id: number,
  sku: string,
  homeId: number,
  revision: number,
  forceRetire: boolean,
): Promise<Result<unknown, string>> => {
  if (action === "retire") {
    if (forceRetire) {
      return okResult(
        await executeReturningRow(
          update(tables.stock_items, { status: "retired" })
            .where({ id })
            .returning("id"),
        ),
      );
    }
    return transitionStockItem(id, { event: "retire", revision });
  }
  if (action === "deleteItem") return deleteStockItem(id);
  return stockItemWrites.update(id, {
    ...itemForm(sku, homeId, revision),
    trackingMode: action === "setUnit" ? "unit" : "bulk",
  });
};

/** Snapshot carrying per-item revision lookup for stock link observers. */
export type RevisionSnapshot<Id extends number> = {
  readonly revision: (id: Id) => number;
};

const mergeFields = <A extends object, B extends object>(
  a: A,
  b: B,
): A & B => ({
  ...a,
  ...b,
});

/** The last command is the only one that can carry a negative control. */
export const stockTrail =
  <Command, Fault>() =>
  <Facts>(
    run: (
      commands: readonly Command[],
      faultFor: (command: Command) => Fault | undefined,
    ) => Promise<Facts>,
  ) =>
  (commands: readonly Command[], fault?: Fault) =>
    withStockDb(() =>
      run(commands, (command) =>
        command === commands.at(-1) ? fault : undefined,
      ),
    );

export const observedSteps = <
  Snapshot extends { state: Record<string, unknown> },
  Command,
  Fields,
>(
  read: () => Promise<Snapshot>,
  send: (command: Command, before: Snapshot) => Promise<Fields>,
) => {
  const [snapshot, save] = lazyRef(read);
  return mapSequential(async (command: Command) => {
    const before = await snapshot();
    const fields = await send(command, before);
    const next = read();
    save(next);
    return {
      ...fields,
      ...commandSides<Snapshot["state"]>(before.state, (await next).state),
    };
  });
};

/** Observe a sequence of commands on an isolated database, applying any
 *  negative-control fault only on the final command. */
export const observeLinkTrail =
  <
    Fixture,
    Command,
    Snapshot extends { readonly state: Record<string, unknown> },
    CommandFields extends Record<string, unknown>,
    Fault extends string = never,
  >(spec: {
    readonly fieldsOf: (command: Command) => CommandFields;
    readonly prepare: () => Promise<Fixture>;
    readonly send: (
      fixture: Fixture,
      command: Command,
      before: NoInfer<Snapshot>,
      fault?: Fault,
    ) => Promise<ModelWriteResult>;
    readonly stored: (fixture: Fixture) => Promise<Snapshot>;
  }) =>
  (commands: readonly Command[], fault?: Fault) =>
    withStockDb(async () => {
      const fixture = await spec.prepare();
      const [readState, setState] = lazyRef(() => spec.stored(fixture));
      const observe = async (command: Command) => {
        const before = await readState();
        const result = await spec.send(
          fixture,
          command,
          before,
          command === commands.at(-1) ? fault : undefined,
        );
        const next = spec.stored(fixture);
        setState(next);
        return mergeFields(
          { ...spec.fieldsOf(command), outcome: writeOutcome(result) },
          commandSides<Snapshot["state"]>(before.state, (await next).state),
        );
      };
      return mapSequential(observe)(commands);
    });

type TrailPatches<
  Command,
  Fields extends TlaRecordSchema,
  Patched extends string,
> = Readonly<Record<Patched, readonly [Command, Partial<TlaFact<Fields>>]>>;

type LinkTrailSpec<
  Command,
  Fault extends string,
  Fields extends TlaRecordSchema,
  Patched extends string,
> = {
  readonly factSet: string;
  readonly fields: Fields;
  readonly initialFault: Partial<TlaFact<Fields>>;
  readonly moduleName: string;
  readonly observe: (
    commands: readonly Command[],
    fault?: Fault,
  ) => Promise<TlaFact<Fields>[]>;
  readonly patches?: TrailPatches<Command, Fields, Patched>;
  readonly trail: readonly Command[];
  readonly victims: Readonly<Record<Fault, Command>>;
};

/** Build the clean fact producer and all negative controls for one stock
 *  relationship model. */
export const linkTrailModel = <
  Command,
  Fault extends string,
  Fields extends TlaRecordSchema,
  Patched extends string = never,
>(
  spec: LinkTrailSpec<Command, Fault, Fields, Patched>,
) => {
  const render = tlaRecordModuleFor(spec.moduleName, [
    spec.factSet,
    spec.fields,
  ]);
  const clean = once(() => spec.observe(spec.trail));
  const atVictim = (command: Command): number => spec.trail.indexOf(command);
  const controlFor = (fault: Fault) => async () => {
    const facts = await clean();
    const at = atVictim(spec.victims[fault]);
    const changed = await spec.observe(spec.trail.slice(0, at + 1), fault);
    return render(
      facts.with(at, requireValue(changed.at(-1), `No victim for ${fault}`)),
    );
  };
  const patchAt =
    (at: number, change: Partial<TlaFact<Fields>>) => async () => {
      const facts = await clean();
      const entry = requireValue(facts[at], "Missing fact to patch");
      return render(facts.with(at, { ...entry, ...change }));
    };
  const controls = {
    ...mapValues(spec.victims, (_command, fault) => controlFor(fault as Fault)),
    ...(spec.patches === undefined
      ? {}
      : mapValues(spec.patches, ([command, change]) =>
          patchAt(atVictim(command), change),
        )),
    invalidBefore: patchAt(0, spec.initialFault),
  } as Record<Fault | Patched | "invalidBefore", () => Promise<string>>;
  return {
    controls,
    data: async () => render(await clean()),
  };
};

/** Patch entry for a negative control that lets a refused command succeed. */
export const writtenPatch = <Command, Fields extends TlaRecordSchema>(
  command: Command,
  change: Partial<TlaFact<Fields>>,
): readonly [Command, Partial<TlaFact<Fields>>] => [
  command,
  { ...change, outcome: "written" },
];
