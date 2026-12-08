import { generateKeyPair } from "#crypto/hybrid.ts";
import {
  deleteStockItem,
  getAllStockItems,
  type StockItemInput,
  stockItemWrites,
} from "#db/stock/items.ts";
import {
  deleteStockLocation,
  getAllStockLocations,
  type StockLocationInput,
  stockLocationWrites,
  transitionStockLocation,
} from "#db/stock/locations.ts";
import { once } from "#fp";
import {
  corruptOneFact,
  type ModelDataSource,
  type TlaFact,
  tlaModule,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import {
  installPublicKey,
  observeInOrder,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import {
  type StockLocationEvent,
  StockLocationEventSchema,
  type StockLocationStatus,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import { STOCK_ITEM_DEFAULTS } from "#shared/stock/primitives.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  action: "Str",
  afterChild: "Bool",
  afterRevision: "Int",
  afterStatus: "Str",
  afterStock: "Int",
  beforeChild: "Bool",
  beforeRevision: "Int",
  beforeStatus: "Str",
  beforeStock: "Int",
  outcome: "Str",
  requestRevision: "Int",
} as const;

/** The events that bring a new location to each status. A new status is a
 *  type error here until it has a route. */
const ROUTES: Record<StockLocationStatus, readonly StockLocationEvent[]> = {
  active: [],
  full: ["mark_full"],
  maintenance: ["start_maintenance"],
  quarantine: ["quarantine"],
  retired: ["retire"],
};

/** The commands that carry no revision. Each one applies to a stored row. */
const PLAIN_ACTIONS = ["delete", "add_child", "move_in"] as const;
/* jscpd:ignore-end */

type Fact = TlaFact<typeof fields>;

const REVISION_ACTIONS = [...StockLocationEventSchema.options, "save"] as const;

type Action =
  | (typeof REVISION_ACTIONS)[number]
  | (typeof PLAIN_ACTIONS)[number]
  | "remove_child"
  | "putaway"
  | "remove_item";

/** One command, and the location that it meets. `stale` means that another
 *  operator saved the location after the page read its revision. */
type Case = {
  readonly action: Action;
  readonly child: boolean;
  readonly stale: boolean;
  readonly status: StockLocationStatus | "absent";
  readonly stock?: number;
};

const withoutChild = (
  action: Action,
  status: Case["status"],
  stock = 0,
): Case => ({ action, child: false, stale: false, status, stock });

/** Each command against each status, with and without a child, and each
 *  command against a deleted location. Production cannot build a retired
 *  location with a child, so the cases hold none. */
const CASES: readonly Case[] = [
  ...StockLocationStatusSchema.options
    .flatMap((status) =>
      (status === "retired" ? [false] : [false, true]).map((child) => ({
        child,
        status,
      })),
    )
    .flatMap((state) => [
      ...REVISION_ACTIONS.flatMap((action) =>
        [false, true].map((stale) => ({ ...state, action, stale })),
      ),
      ...[
        ...PLAIN_ACTIONS,
        ...(state.child ? ["remove_child" as const] : []),
      ].map((action) => ({ ...state, action, stale: false })),
    ]),
  ...[...REVISION_ACTIONS, "delete" as const].map((action) =>
    withoutChild(action, "absent"),
  ),
  ...[1, 2].flatMap((stock) =>
    (["retire", "remove_item"] as const).map((action) =>
      withoutChild(action, "active", stock),
    ),
  ),
  ...(["active", "retired", "absent"] as const).map((status) =>
    withoutChild("putaway", status),
  ),
  withoutChild("putaway", "active", 1),
];

/** The form of one location with no limit. A location at the top is a site. */
const formOf = (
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

const add = async (code: string, parentPath: string) =>
  requireSuccess(
    await stockLocationWrites.create(formOf(code, parentPath, null)),
    `The model cannot add ${code}`,
  );

const itemForm = (sku: string, locationId: number): StockItemInput => ({
  ...STOCK_ITEM_DEFAULTS,
  description: "",
  expectedRevision: null,
  heightMm: null,
  lengthMm: null,
  listingId: null,
  locationId,
  name: sku,
  sku,
  weightG: null,
  widthMm: null,
});

/** What the database holds for one location. Zero denotes no revision. */
const stored = async (id: number) => {
  const [rows, items] = await Promise.all([
    getAllStockLocations(),
    getAllStockItems(),
  ]);
  const row = rows.find((location) => location.id === id);
  return {
    child: rows.find((location) => location.parentId === id),
    items: items.filter((item) => item.locationId === id),
    revision: row?.revision ?? 0,
    status: row?.status ?? ("absent" as const),
  };
};

/** Retire a location and delete it. Answers the verdict of the delete. */
const retireAndDelete = async (id: number) => {
  const { revision } = await stored(id);
  requireSuccess(
    await transitionStockLocation(id, { event: "retire", revision }),
    `The model cannot retire location ${id}`,
  );
  return deleteStockLocation(id);
};

/** Add a location, give it a child if the case asks, and move it to a
 *  status with the production commands. */
const prepare = async (
  code: string,
  child: boolean,
  status: StockLocationStatus,
  stock: number,
): Promise<number> => {
  const { id } = await add(code, "");
  if (child) await add("Z", code);
  await observeInOrder(
    Array.from({ length: stock }, (_, index) => index),
    async (index) =>
      requireSuccess(
        await stockItemWrites.create(itemForm(`${code}-${index}`, id)),
        `The model cannot add stock to ${code}`,
      ),
  );
  await observeInOrder(ROUTES[status], async (event) =>
    requireSuccess(
      await transitionStockLocation(id, {
        event,
        revision: (await stored(id)).revision,
      }),
      `The model cannot send ${event} to ${code}`,
    ),
  );
  return id;
};

/** Send one command. `revision` is the revision that the page read. */
const send = async (
  action: Action,
  id: number,
  code: string,
  revision: number,
) => {
  switch (action) {
    case "save":
      return stockLocationWrites.update(id, formOf(code, "", revision));
    case "delete":
      return deleteStockLocation(id);
    case "add_child":
      return stockLocationWrites.create(formOf("N", code, null));
    case "move_in": {
      const other = await add(`${code}M`, "");
      return stockLocationWrites.update(
        other.id,
        formOf(other.code, code, other.revision),
      );
    }
    case "remove_child":
      return retireAndDelete(
        requireValue((await stored(id)).child, `${code} holds no child`).id,
      );
    case "putaway":
      return stockItemWrites.create(itemForm(`${code}-N`, id));
    case "remove_item":
      return deleteStockItem(
        requireValue((await stored(id)).items[0], `${code} holds no stock`).id,
      );
    default:
      return transitionStockLocation(id, { event: action, revision });
  }
};

/** Read both sides of the real write. An unexpected error does not become
 *  a refusal fact. */
const observe = async ([at, kase]: [number, Case]): Promise<Fact> => {
  const code = `S${at}`;
  const id = await prepare(
    code,
    kase.child,
    kase.status === "absent" ? "retired" : kase.status,
    kase.stock ?? 0,
  );
  // The revision that the page of the operator read.
  const page = (await stored(id)).revision;
  if (kase.status === "absent") {
    requireSuccess(
      await deleteStockLocation(id),
      `The model cannot delete ${code}`,
    );
  }
  if (kase.stale) {
    requireSuccess(
      await stockLocationWrites.update(id, formOf(code, "", page)),
      `The model cannot save ${code} before the old command`,
    );
  }
  const before = await stored(id);
  const verdict = await send(kase.action, id, code, page);
  const after = await stored(id);
  return {
    action: kase.action,
    afterChild: after.child !== undefined,
    afterRevision: after.revision,
    afterStatus: after.status,
    afterStock: after.items.length,
    beforeChild: before.child !== undefined,
    beforeRevision: before.revision,
    beforeStatus: before.status,
    beforeStock: before.items.length,
    outcome: verdict.ok ? "written" : verdict.error,
    requestRevision: REVISION_ACTIONS.some((name) => name === kase.action)
      ? page
      : 0,
  };
};

const ownerKeyPair = once(generateKeyPair);

/** One run of the cases serves the proof and each control. */
const proofFacts = once(
  (): Promise<Fact[]> =>
    withSubscriptionDb(async () => {
      const { publicKey } = await ownerKeyPair();
      await installPublicKey(publicKey);
      return observeInOrder([...CASES.entries()], observe);
    }),
);

const commandData =
  (control?: (facts: readonly Fact[]) => readonly Fact[]): ModelDataSource =>
  async () => {
    const facts = await proofFacts();
    return tlaModule("StockLocationCommandsData", [
      tlaRecords("CommandFacts", fields, control ? control(facts) : facts),
    ]);
  };

/** Change the one fact that holds every value of `victim`. */
const control = (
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
  );

/** The write of a status event that the command must refuse. */
const moved =
  (afterStatus: StockLocationStatus) =>
  (fact: Fact): Partial<Fact> => ({
    afterRevision: fact.beforeRevision + 1,
    afterStatus,
    outcome: "written",
  });

export const stockLocationCommandData = commandData();

/* jscpd:ignore-start -- static data, not code */
/** A stale command commits, as it would without the revision check. */
export const staleReopenData = control(
  {
    action: "reopen",
    beforeChild: false,
    beforeStatus: "quarantine",
    outcome: "stale",
  },
  moved("active"),
);

/** The second delete fails with a server error instead of not found. */
export const failedSecondDeleteData = control(
  { action: "delete", beforeStatus: "absent" },
  () => ({ outcome: "failed" }),
);

/** A location retires while it holds a child. */
export const retiredWithChildData = control(
  {
    action: "retire",
    beforeChild: true,
    beforeStatus: "active",
    outcome: "not_empty",
  },
  moved("retired"),
);

/** A retired location takes a new child. */
export const childOfRetiredData = control(
  { action: "add_child", beforeStatus: "retired" },
  () => ({ afterChild: true, outcome: "written" }),
);

/** A retired location opens again. */
export const reopenedRetiredData = control(
  { action: "reopen", beforeStatus: "retired", outcome: "refused" },
  moved("active"),
);

/** A delete removes a location that is in use. */
export const deletedInUseData = control(
  { action: "delete", beforeChild: false, beforeStatus: "active" },
  () => ({ afterRevision: 0, afterStatus: "absent", outcome: "written" }),
);

/** A location retires while it still holds stock. */
export const retiredWithStockData = control(
  { action: "retire", beforeStatus: "active", beforeStock: 1 },
  moved("retired"),
);

/** Stock enters a retired location. */
export const stockOfRetiredData = control(
  { action: "putaway", beforeStatus: "retired" },
  () => ({ afterStock: 1, outcome: "written" }),
);
/* jscpd:ignore-end */
