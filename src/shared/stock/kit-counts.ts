// effects: pure
/** Count each part after all the kits that need it. */
import { byId, mapBy, requiredMapValue } from "#fp";
import { sortedByString } from "#fp-strings";
import { finishOrder } from "#shared/graph.ts";
import { errorResult, okResult } from "#shared/result.ts";
import type {
  StockKitLink,
  StockMeasureItem,
} from "#shared/stock/calculators.ts";

type Part = Omit<StockKitLink, "packedInsideParent">;
type Demand = { readonly all: number; readonly required: number };
const ONE_KIT: Demand = { all: 1, required: 1 };
const NO_PARTS: ReadonlyMap<number, Demand> = new Map();

const linksByParent = (links: readonly Part[]) =>
  Map.groupBy(links, (link) => link.parentItemId);

/** Optional paths add to the assembled load but never to the required count. */
const addPath = (
  current: Demand | undefined,
  parent: Demand,
  link: Part,
): Demand => ({
  all: (current?.all ?? 0) + parent.all * link.quantityRequired,
  required:
    (current?.required ?? 0) +
    (link.requiredInKit ? parent.required * link.quantityRequired : 0),
});

type Roots = number | ReadonlyMap<number, number>;

/** A direct requirement can cover the same units as the kit. Apply that
 * minimum before the part passes its count to its own accessories. */
const parentDemand = (
  roots: Roots,
  demand: Map<number, Demand>,
  id: number,
) => {
  if (typeof roots === "number") {
    return id === roots ? ONE_KIT : requiredMapValue(demand, id);
  }
  const direct = roots.get(id);
  if (direct !== undefined && direct > (demand.get(id)?.required ?? 0)) {
    // single-assignment-ignore: Set the final minimum once per item.
    demand.set(id, { all: direct, required: direct });
  }
  return requiredMapValue(demand, id);
};

const countParts = (
  outgoing: ReturnType<typeof linksByParent>,
  roots: Roots,
) => {
  const linksFrom = (id: number) => outgoing.get(id) ?? [];
  const children = (id: number) =>
    linksFrom(id).map((link) => link.accessoryItemId);
  const demand = new Map<number, Demand>();
  const visited = new Set<number>();
  const starts = typeof roots === "number" ? [roots] : roots.keys();
  for (const id of finishOrder(starts, children)) {
    // single-assignment-ignore: A link to a visited item proves a loop.
    visited.add(id);
    const parent = parentDemand(roots, demand, id);
    for (const link of linksFrom(id)) {
      const child = link.accessoryItemId;
      if (visited.has(child)) return errorResult("loop" as const);
      const total = addPath(demand.get(child), parent, link);
      if (!Number.isSafeInteger(total.all)) return errorResult(child);
      // single-assignment-ignore: Keep one exact total per reachable item.
      demand.set(child, total);
    }
  }
  return okResult(demand);
};

export const kitPartsFor = (links: readonly Part[]) => {
  const outgoing = linksByParent(links);
  return (rootId: number) => {
    if (!outgoing.has(rootId)) return NO_PARTS;
    const result = countParts(outgoing, rootId);
    if (result.ok) return result.value;
    if (result.error === "loop") {
      throw new Error(`The kit links of stock item ${rootId} form a loop`);
    }
    throw new RangeError(
      `The kit quantity for stock item ${result.error} exceeds the safe integer limit`,
    );
  };
};

type DirectLink = {
  readonly listingId: number;
  readonly stockItemId: number;
  readonly quantityRequired: number;
};
type Item = Pick<StockMeasureItem, "id" | "name" | "sku">;
export type NeededItem = Item & { readonly quantity: number };
export type BookingNeeds =
  | { readonly kind: "items"; readonly items: readonly NeededItem[] }
  | { readonly kind: "broken" };
const bySku = sortedByString((item: NeededItem) => item.sku);
const perListing = mapBy(
  "stockItemId",
  (link: DirectLink) => link.quantityRequired,
);
const BROKEN = { kind: "broken" } as const;
const EMPTY = { items: [], kind: "items" } as const;

/** Each listing has one kit, even when the order books it on several dates. */
export const bookingNeedsFor = (
  items: readonly Item[],
  direct: readonly DirectLink[],
  links: readonly Part[],
) => {
  const catalogue = byId(items);
  const outgoing = linksByParent(links.filter((link) => link.requiredInKit));
  const groups = Map.groupBy(direct, (link) => link.listingId);
  const kits = new Map(
    Array.from(groups, ([id, rows]) => [
      id,
      countParts(outgoing, perListing(rows)),
    ]),
  );
  return (listingId: number, booked: number): BookingNeeds => {
    const kit = kits.get(listingId);
    if (!kit) return EMPTY;
    if (!kit.ok) return BROKEN;
    const needs: NeededItem[] = [];
    for (const [id, count] of kit.value) {
      const item = catalogue.get(id);
      const quantity = count.required * booked;
      if (!item || !Number.isSafeInteger(quantity)) return BROKEN;
      // single-assignment-ignore: Emit each part once for this booking.
      needs.push({ ...item, quantity });
    }
    return { items: bySku(needs), kind: "items" } as const;
  };
};
