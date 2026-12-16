import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { type StockItemInput, stockItemWrites } from "#db/stock/items.ts";
import {
  type StockLocationInput,
  stockLocationWrites,
} from "#db/stock/locations.ts";
import { mapSequential, once } from "#fp";
import {
  corruptOneFact,
  type ModelDataSource,
  type PrefixedFields,
  prefixFields,
  type TlaFact,
  tlaModule,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import {
  installModelOwnerKey,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import {
  errorResult,
  okResult,
  type Result,
  requireSuccess,
} from "#shared/result.ts";
import type { CatalogImpactRefusal } from "#shared/stock/forecast/catalog-impact.ts";
import { STOCK_ITEM_DEFAULTS } from "#shared/stock/primitives.ts";

/** Result shape accepted by stock model observers (plain string or impact refusal). */
export type ModelWriteResult = Result<unknown, string | CatalogImpactRefusal>;

/** One write result rendered as its TLA outcome word (`written` or its error). */
export const writeOutcome = (result: ModelWriteResult): string =>
  result.ok
    ? "written"
    : typeof result.error === "string"
      ? result.error
      : "impact_confirmation_required";

/** The form of one location with no limit. A location at the top is a site. */
export const locationForm = (
  code: string,
  parentPath: string,
  expectedRevision: number | null,
): StockLocationInput => ({
  code,
  expectedRevision,
  innerHeightMm: null,
  innerLengthMm: null,
  innerWidthMm: null,
  kind: parentPath === "" ? "site" : "zone",
  maxVolumeCm3: null,
  maxWeightG: null,
  name: code,
  notes: "",
  parentPath,
});

export const addLocation = async (code: string, parentPath: string) =>
  requireSuccess(
    await stockLocationWrites.create(locationForm(code, parentPath, null)),
    `The model cannot add ${code}`,
  );

/** The form of one single item with no listing and no measure. */
export const itemForm = (
  sku: string,
  locationId: number,
  expectedRevision: number | null,
): StockItemInput => ({
  ...STOCK_ITEM_DEFAULTS,
  description: "",
  expectedRevision,
  heightMm: null,
  lengthMm: null,
  locationId,
  name: sku,
  poolId: null,
  sku,
  weightG: null,
  widthMm: null,
});

export const addItem = async (
  sku: string,
  locationId: number,
  overrides?: Partial<StockItemInput>,
) =>
  requireSuccess(
    await stockItemWrites.create({
      ...itemForm(sku, locationId, null),
      ...overrides,
    }),
    `The model cannot add the item ${sku}`,
  );

/** Run stock writes on an isolated production schema with an owner key. */
export const withStockDb: typeof withSubscriptionDb = (work) =>
  withSubscriptionDb(async () => {
    await installModelOwnerKey();
    await setAdminFeatureEnabled("warehouse", true);
    return work();
  });

/** Send each event in turn to the row that the model calls `name`. */
export const sendInOrder = <Event extends string>(
  events: readonly Event[],
  name: string,
  send: (event: Event) => Promise<Result<unknown, string>>,
) =>
  mapSequential(async (event: Event) =>
    requireSuccess(
      await send(event),
      `The model cannot send ${event} to ${name}`,
    ),
  )(events);

/** Project a keyed stock allocation result into a model verdict. */
export const keyedWriteOutcome = (
  res: Result<{ readonly replayed: boolean }, { readonly code: string }>,
): Result<unknown, string> =>
  !res.ok
    ? errorResult(res.error.code)
    : res.value.replayed
      ? errorResult("replayed")
      : okResult(res.value);

/** The stored values of one row on each side of a command, as flat fields:
 *  `status` gives `beforeStatus` and `afterStatus`. */
type Sides<State extends Readonly<Record<string, unknown>>> = PrefixedFields<
  "after",
  State
> &
  PrefixedFields<"before", State>;

type RevisionState = Readonly<Record<string, unknown>> & {
  readonly revision: number;
};

/** What one command shows: the verdict, and the row on each side. */
type Observed<State extends Readonly<Record<string, unknown>>, Action> = {
  readonly action: Action;
  readonly outcome: string;
  readonly requestRevision: number;
} & Sides<State>;

export const commandSides = <State extends Readonly<Record<string, unknown>>>(
  before: State,
  after: State,
): Sides<State> => ({
  ...prefixFields("after", after),
  ...prefixFields("before", before),
});

/** The read of the stored values of one row, and its delete. */
type RowAccess<State> = {
  read: (id: number) => Promise<State>;
  remove: (id: number) => Promise<Result<unknown, string>>;
};

/** Send one command to a row that the model prepared, and read both sides
 *  of the real write. `absent` deletes the row first. `stale` saves the row
 *  after the page read its revision. An unexpected error does not become a
 *  refusal fact. */
const observeCommand = async <
  State extends RevisionState,
  Action extends string,
>(
  spec: {
    absent: boolean;
    action: Action;
    carriesRevision: boolean;
    id: number;
    name: string;
    send: (
      action: Action | "save",
      revision: number,
    ) => Promise<ModelWriteResult>;
    stale: boolean;
  } & RowAccess<State>,
): Promise<Observed<State, Action>> => {
  // The revision that the page of the operator read.
  const initial = await spec.read(spec.id);
  const page = initial.revision;
  if (spec.absent) {
    requireSuccess(
      await spec.remove(spec.id),
      `The model cannot delete ${spec.name}`,
    );
  }
  if (spec.stale) {
    requireSuccess(
      await spec.send("save", page),
      `The model cannot save ${spec.name} before the old command`,
    );
  }
  const before = spec.absent || spec.stale ? await spec.read(spec.id) : initial;
  const verdict = await spec.send(spec.action, page);
  const after = await spec.read(spec.id);
  return {
    action: spec.action,
    outcome: writeOutcome(verdict),
    requestRevision: spec.carriesRevision ? page : 0,
    ...commandSides(before, after),
  };
};

/** Each action against one state, once for each age of the revision that
 *  the command carries. `stale` means that the revision is old. */
const atAges =
  (ages: readonly boolean[]) =>
  <Action, State extends object>(actions: readonly Action[], state: State) =>
    actions.flatMap((action) =>
      ages.map((stale) => ({ ...state, action, stale })),
    );

/** Each action with the current revision and with an old one. */
export const atBothAges = atAges([false, true]);

/** Each action with the current revision. */
export const atCurrentAge = atAges([false]);

/** The facts of one command model, and its negative controls. Each case
 *  runs on the production schema. `prepare` builds the row of one case and
 *  says how to send a command to it. A case with the status `absent`
 *  deletes the row first, so `prepare` must build a row that can go. `fact`
 *  states that the observed values are the fields of a fact. One run of the
 *  cases serves the proof and each control. */
export const commandModel = <
  const Fields extends Readonly<Record<string, "Bool" | "Int" | "Str">>,
  Case extends {
    readonly action: string;
    readonly stale: boolean;
    readonly status: string;
  },
  State extends RevisionState,
>(
  module: string,
  fields: Fields,
  cases: readonly Case[],
  spec: {
    carriesRevision: (action: Case["action"]) => boolean;
    fact: (observed: Observed<State, Case["action"]>) => TlaFact<Fields>;
    prepare: (
      at: number,
      kase: Case,
    ) => Promise<
      Pick<
        Parameters<typeof observeCommand<State, Case["action"]>>[0],
        "id" | "name" | "send"
      >
    >;
  } & RowAccess<State>,
) => {
  type Fact = TlaFact<Fields>;
  const observe = async ([at, kase]: [number, Case]): Promise<Fact> =>
    spec.fact(
      await observeCommand<State, Case["action"]>({
        ...(await spec.prepare(at, kase)),
        absent: kase.status === "absent",
        action: kase.action,
        carriesRevision: spec.carriesRevision(kase.action),
        read: spec.read,
        remove: spec.remove,
        stale: kase.stale,
      }),
    );
  const proofFacts = once(
    (): Promise<Fact[]> =>
      withStockDb(() => mapSequential(observe)([...cases.entries()])),
  );
  const commandData =
    (change?: (facts: readonly Fact[]) => readonly Fact[]): ModelDataSource =>
    async () => {
      const facts = await proofFacts();
      return tlaModule(`${module}Data`, [
        tlaRecords("CommandFacts", fields, change ? change(facts) : facts),
      ]);
    };
  return {
    /** Change the one fact that holds every value of `victim`. */
    control: (
      victim: Partial<Fact>,
      change: (fact: Fact) => Partial<Fact>,
    ): ModelDataSource =>
      commandData((facts) =>
        corruptOneFact(
          facts,
          (fact) => {
            const held: Readonly<Record<string, unknown>> = fact;
            return Object.entries(victim).every(
              ([key, value]) => held[key] === value,
            );
          },
          `The model has no fact with ${JSON.stringify(victim)}`,
          (fact) => ({ ...fact, ...change(fact) }),
        ),
      ),
    data: commandData(),
  };
};

/** The write of a status event that the command must refuse. */
export const movedTo =
  <Status extends string>(afterStatus: Status) =>
  (fact: { readonly beforeRevision: number }) => ({
    afterRevision: fact.beforeRevision + 1,
    afterStatus,
    outcome: "written",
  });
