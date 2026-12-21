import * as v from "valibot";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import { type StockItemInput, stockItemWrites } from "#db/stock/items.ts";
import {
  type StockLocationInput,
  stockLocationWrites,
} from "#db/stock/locations.ts";
import { lazyRef, mapSequential, once } from "#fp";
import {
  installPublicKey,
  withModelClock,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { type Result, requireSuccess } from "#shared/result.ts";
import type { LinkResult } from "#shared/stock/catalogue-impact.ts";
import { STOCK_ITEM_DEFAULTS } from "#shared/stock/primitives.ts";

/** These fixtures have no bookings. An impact preview is not a valid outcome. */
export const writeOutcome = (result: LinkResult<unknown, string>): string =>
  result.ok ? "written" : v.parse(v.string(), result.error);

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
    `Cannot add ${code}`,
  );

export const openStockSite = async () => {
  await setAdminFeatureEnabled("warehouse", true);
  return addLocation("SITE", "");
};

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

export const addItem = async (sku: string, locationId: number) =>
  requireSuccess(
    await stockItemWrites.create(itemForm(sku, locationId, null)),
    `Cannot add the item ${sku}`,
  );

const ownerKeyPair = once(generateKeyPair);

/** Run stock writes on an isolated production schema with an owner key. */
export const withStockDb: typeof withModelClock = (work) =>
  withModelClock(async (clock) => {
    const { publicKey } = await ownerKeyPair();
    await installPublicKey(publicKey);
    return work(clock);
  });

/** Send each event in turn to the same row. */
export const sendInOrder = <Event extends string>(
  events: readonly Event[],
  name: string,
  send: (event: Event) => Promise<Result<unknown, string>>,
) =>
  mapSequential(async (event: Event) =>
    requireSuccess(await send(event), `Cannot send ${event} to ${name}`),
  )(events);

/** Every command sees the rows that its predecessor left, even after refusal. */
export const observedSteps = <Snapshot extends { state: object }, Command>(
  read: () => Promise<Snapshot>,
  send: (command: Command, before: Snapshot) => Promise<string>,
) => {
  const [snapshot, save] = lazyRef(read);
  return mapSequential(async (command: Command) => {
    const before = await snapshot();
    const outcome = await send(command, before);
    const next = read();
    save(next);
    const after: Snapshot["state"] = (await next).state;
    const previous: Snapshot["state"] = before.state;
    return { after, before: previous, outcome };
  });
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

/** A deleted row has no status or revision for a subsequent command. */
export const commandRow = (row?: { revision: number; status: string }) => ({
  revision: row?.revision ?? 0,
  status: row?.status ?? "absent",
});

/** Read the page first. A concurrent save or delete precedes the command. */
export const observeCommands = <
  Case extends {
    readonly action: string;
    readonly stale: boolean;
    readonly status: string;
  },
  State extends { revision: number },
>(
  cases: readonly Case[],
  spec: {
    carriesRevision: (action: Case["action"]) => boolean;
    prepare: (
      at: number,
      kase: Case,
    ) => Promise<{
      id: number;
      name: string;
      send: (
        action: Case["action"] | "save",
        revision: number,
      ) => Promise<LinkResult<unknown, string>>;
    }>;
    read: (id: number) => Promise<State>;
    remove: (id: number) => Promise<Result<unknown, string>>;
  },
) => {
  const observe = async ([at, kase]: [number, Case]) => {
    const { id, name, send } = await spec.prepare(at, kase);
    const page = await spec.read(id);
    const absent = kase.status === "absent";
    if (absent) requireSuccess(await spec.remove(id), `Cannot delete ${name}`);
    if (kase.stale) {
      requireSuccess(await send("save", page.revision), `Cannot save ${name}`);
    }
    const before = absent || kase.stale ? await spec.read(id) : page;
    const outcome = writeOutcome(await send(kase.action, page.revision));
    return {
      action: kase.action,
      after: await spec.read(id),
      before,
      name,
      outcome,
      requestRevision: spec.carriesRevision(kase.action) ? page.revision : 0,
    };
  };
  return () => withStockDb(() => mapSequential(observe)([...cases.entries()]));
};
