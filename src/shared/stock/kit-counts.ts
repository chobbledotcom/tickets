// effects: pure
/** Count each part after all the kits that need it. */
import { byId, fieldById, filter, mapBy, requiredMapValue } from "#fp";
import { sortedByString } from "#fp-strings";
import { collectItemsWith } from "#shared/fp-cells.ts";
import { mapDefinedBy, mapMapValues } from "#shared/fp-records.ts";
import { addToTotal } from "#shared/fp-totals.ts";
import { finishOrder } from "#shared/graph.ts";
import { errorResult, okResult, parseEach } from "#shared/result.ts";
import type {
  StockKitLink,
  StockMeasureItem,
} from "#shared/stock/calculators.ts";
import type { StockPoolRow } from "#shared/stock/pools.ts";

type Part = Omit<StockKitLink, "packedInsideParent">;
type Demand = {
  readonly id: number;
  readonly all: number;
  readonly required: number;
};
type Roots = number | ReadonlyMap<number, number>;
const NO_PARTS: readonly Demand[] = [];

const linksByParent = (links: readonly Part[]) =>
  Map.groupBy(links, (link) => link.parentItemId);

const partOrder = (
  linksFrom: (id: number) => readonly Part[],
  roots: Roots,
) => {
  const starts = typeof roots === "number" ? [roots] : roots.keys();
  const order = finishOrder(starts, (id) =>
    linksFrom(id).map((link) => link.accessoryItemId),
  );
  return new Map(order.map((id, index) => [id, index]));
};

/** A direct requirement can cover the same units as the kit. Apply that
 * minimum before the part passes its count to its own accessories. */
const minimumFor = (roots: Roots, id: number) =>
  typeof roots === "number" ? Number(id === roots) : (roots.get(id) ?? 0);

const countParts = (
  outgoing: ReturnType<typeof linksByParent>,
  roots: Roots,
  credit?: (id: number, required: number) => number,
) => {
  const linksFrom = (id: number) => outgoing.get(id) ?? [];
  const order = partOrder(linksFrom, roots);
  const all = new Map<number, number>();
  const required = new Map<number, number>();
  const demandFor = (id: number) => {
    const minimum = minimumFor(roots, id);
    const parent = {
      all: Math.max(minimum, all.get(id) ?? 0),
      id,
      required: Math.max(minimum, required.get(id) ?? 0),
    };
    return { parent, slots: credit?.(id, parent.required) ?? 0 };
  };
  const addAccessories = (parent: Demand, index: number, slots: number) => {
    for (const link of linksFrom(parent.id)) {
      const { accessoryItemId: child, quantityRequired: units } = link;
      if (requiredMapValue(order, child) <= index) return "loop" as const;
      const total = addToTotal(all, child, (parent.all + slots) * units);
      if (!Number.isSafeInteger(total)) return child;
      if (link.requiredInKit)
        addToTotal(required, child, (parent.required + slots) * units);
    }
    return null;
  };
  return collectItemsWith<Demand, number | "loop" | null>((emit) => {
    for (const [id, index] of order) {
      const { parent, slots } = demandFor(id);
      if (id !== roots && parent.all) emit(parent);
      if (parent.all + slots === 0) continue;
      const problem = addAccessories(parent, index, slots);
      if (problem !== null) return problem;
    }
    return null;
  });
};

export const kitPartsFor = (links: readonly Part[]) => {
  const outgoing = linksByParent(links);
  return (rootId: number) => {
    if (!outgoing.has(rootId)) return NO_PARTS;
    const { items, result } = countParts(outgoing, rootId);
    if (result === null) return items;
    if (result === "loop") {
      throw new Error(`The kit links of stock item ${rootId} form a loop`);
    }
    throw new RangeError(
      `The kit quantity for stock item ${result} exceeds the safe integer limit`,
    );
  };
};

type DirectLink = {
  readonly listingId: number;
  readonly stockItemId: number;
  readonly quantityRequired: number;
};
type PoolLink = Pick<DirectLink, "listingId" | "quantityRequired"> & {
  readonly poolId: number;
  readonly poolName: string;
};
type Item = Pick<StockMeasureItem, "id" | "name" | "sku">;
type Requirement = { readonly quantity: number; readonly assigned?: number };
export type NeededItem = Item & Requirement;
export type NeededPool = StockPoolRow & Requirement;
export type BookingNeeds =
  | {
      readonly kind: "items";
      readonly items: readonly NeededItem[];
      readonly pools: readonly NeededPool[];
    }
  | { readonly kind: "broken" };
const bySku = sortedByString((item: NeededItem) => item.sku);
const byName = sortedByString((pool: PoolLink) => pool.poolName);
const perListing = mapBy(
  "stockItemId",
  (link: DirectLink) => link.quantityRequired,
);
const BROKEN = { kind: "broken" } as const;
const NO_POOLS: readonly PoolLink[] = [];

const counted = <T extends object>(row: T | undefined, quantity: number) =>
  row && Number.isSafeInteger(quantity)
    ? okResult({ ...row, quantity })
    : errorResult(BROKEN);

const neededItems = (catalogue: ReadonlyMap<number, Item>, booked: number) =>
  parseEach(({ id, required }: Demand) =>
    counted(catalogue.get(id), required * booked),
  );

const poolsFor = (pools: readonly PoolLink[]) => {
  const linked = mapMapValues(
    Map.groupBy(pools, (pool) => pool.listingId),
    byName,
  );
  return (listingId: number, booked: number) =>
    parseEach(({ poolId, poolName, quantityRequired }: PoolLink) =>
      counted({ id: poolId, name: poolName }, quantityRequired * booked),
    )(linked.get(listingId) ?? NO_POOLS);
};

const requiredLinks = filter((link: Part) => link.requiredInKit);

const bookingCatalogue = (
  items: readonly Item[],
  direct: readonly DirectLink[],
  links: readonly Part[],
  pools: readonly PoolLink[],
) => ({
  catalogue: byId(items),
  groups: Map.groupBy(direct, (link) => link.listingId),
  outgoing: linksByParent(
    requiredLinks(links).toSorted(
      (a, b) => a.accessoryItemId - b.accessoryItemId,
    ),
  ),
  poolNeeds: poolsFor(pools),
});

const withCatalogue =
  <T>(calculate: (data: ReturnType<typeof bookingCatalogue>) => T) =>
  (...inputs: Parameters<typeof bookingCatalogue>) =>
    calculate(bookingCatalogue(...inputs));

/** Each listing has one kit, even when the order books it on several dates. */
export const bookingNeedsFor = withCatalogue(
  ({ catalogue, groups, outgoing, poolNeeds }) => {
    const kits = mapMapValues(groups, (rows) =>
      countParts(outgoing, perListing(rows)),
    );
    return (listingId: number, booked: number): BookingNeeds => {
      const kit = kits.get(listingId);
      if (kit && kit.result !== null) return BROKEN;
      const needs = neededItems(catalogue, booked)(kit?.items ?? NO_PARTS);
      if (!needs.ok) return needs.error;
      const rows = bySku(needs.value);
      const demand = poolNeeds(listingId, booked);
      return demand.ok
        ? { items: rows, kind: "items", pools: demand.value }
        : demand.error;
    };
  },
);

type Claim = {
  readonly id: number;
  readonly stockItemId: number;
  readonly quantity: number;
  readonly poolId: number | null;
  readonly itemStatus: string;
};

type Coverage = { needs: BookingNeeds; extras: ReadonlyMap<number, number> };
const noCredit: Coverage = { extras: new Map(), needs: BROKEN };

/** Reserve the named units first. Only the balance can fill a pool slot. */
const bookingCredits = (
  claims: readonly Claim[],
  pools: readonly NeededPool[],
) => {
  const remaining = fieldById("quantity")(pools);
  const assigned = new Map<number, number>();
  const used = new Map<number, number>();
  const usable = claims
    .filter((row) => row.itemStatus === "available")
    .toSorted((a, b) => b.stockItemId - a.stockItemId || a.id - b.id);
  const byItem = Map.groupBy(usable, (row) => row.stockItemId);
  const members = usable.filter(
    (row) => row.poolId !== null && remaining.has(row.poolId),
  );
  const credit = (id: number, required: number) => {
    const rows = byItem.get(id) ?? [];
    return rows.reduce((pooled, row) => {
      const item = Math.min(required - (assigned.get(id) ?? 0), row.quantity);
      addToTotal(assigned, id, item);
      const { poolId } = row;
      const slots =
        poolId === null
          ? 0
          : Math.min(row.quantity - item, remaining.get(poolId) ?? 0);
      if (poolId !== null) addToTotal(remaining, poolId, -slots);
      addToTotal(used, row.id, item + slots);
      return pooled + slots;
    }, 0);
  };
  const extras = () =>
    mapDefinedBy(
      claims,
      (row) => row.id,
      (row) => {
        const extra = row.quantity - (used.get(row.id) ?? 0);
        return extra > 0 ? extra : undefined;
      },
    );
  return { assigned, credit, extras, members, remaining };
};

/** Visit pool parents before their parts. Stock outside a slot adds no kit. */
export const bookingCoverageFor = withCatalogue(
  ({ catalogue, groups, outgoing, poolNeeds }) =>
    (listingId: number, booked: number, claims: readonly Claim[]): Coverage => {
      const demand = poolNeeds(listingId, booked);
      if (!demand.ok) return noCredit;
      const { assigned, credit, extras, members, remaining } = bookingCredits(
        claims,
        demand.value,
      );
      const roots = mapBy("stockItemId", (_row: Claim) => 0)(members);
      for (const row of groups.get(listingId) ?? []) {
        addToTotal(roots, row.stockItemId, row.quantityRequired * booked);
      }
      const kit = countParts(outgoing, roots, credit);
      if (kit.result !== null) return noCredit;
      const needs = neededItems(catalogue, 1)(kit.items);
      if (!needs.ok) return noCredit;
      return {
        extras: extras(),
        needs: {
          items: bySku(needs.value).map((row) => ({
            ...row,
            assigned: assigned.get(row.id) ?? 0,
          })),
          kind: "items",
          pools: demand.value.map((row) => ({
            ...row,
            assigned: row.quantity - requiredMapValue(remaining, row.id),
          })),
        },
      };
    },
);
