// effects: pure
/** Count each part after all the kits that need it. */
import { byId, mapBy, requiredMapValue } from "#fp";
import { sortedByString } from "#fp-strings";
import { collectItemsWith } from "#shared/fp-cells.ts";
import { mapMapValues } from "#shared/fp-records.ts";
import { addToTotal } from "#shared/fp-totals.ts";
import { finishOrder } from "#shared/graph.ts";
import { errorResult, okResult, parseEach } from "#shared/result.ts";
import type {
  StockKitLink,
  StockMeasureItem,
} from "#shared/stock/calculators.ts";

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
) => {
  const linksFrom = (id: number) => outgoing.get(id) ?? [];
  const order = partOrder(linksFrom, roots);
  const all = new Map<number, number>();
  const required = new Map<number, number>();
  const addAccessories = (parent: Demand, index: number) => {
    for (const link of linksFrom(parent.id)) {
      const { accessoryItemId: child, quantityRequired: units } = link;
      if (requiredMapValue(order, child) <= index) return "loop" as const;
      const total = addToTotal(all, child, parent.all * units);
      if (!Number.isSafeInteger(total)) return child;
      if (link.requiredInKit)
        addToTotal(required, child, parent.required * units);
    }
    return null;
  };
  return collectItemsWith<Demand, number | "loop" | null>((emit) => {
    for (const [id, index] of order) {
      const minimum = minimumFor(roots, id);
      const parent = {
        all: Math.max(minimum, all.get(id) ?? 0),
        id,
        required: Math.max(minimum, required.get(id) ?? 0),
      };
      if (id !== roots) emit(parent);
      const problem = addAccessories(parent, index);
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

const neededItems = (catalogue: ReadonlyMap<number, Item>, booked: number) =>
  parseEach(({ id, required }: Demand) => {
    const item = catalogue.get(id);
    const quantity = required * booked;
    return item && Number.isSafeInteger(quantity)
      ? okResult({ ...item, quantity })
      : errorResult(BROKEN);
  });

/** Each listing has one kit, even when the order books it on several dates. */
export const bookingNeedsFor = (
  items: readonly Item[],
  direct: readonly DirectLink[],
  links: readonly Part[],
) => {
  const catalogue = byId(items);
  const outgoing = linksByParent(links.filter((link) => link.requiredInKit));
  const groups = Map.groupBy(direct, (link) => link.listingId);
  const kits = mapMapValues(groups, (rows) =>
    countParts(outgoing, perListing(rows)),
  );
  return (listingId: number, booked: number): BookingNeeds => {
    const kit = kits.get(listingId);
    if (!kit) return EMPTY;
    if (kit.result !== null) return BROKEN;
    const needs = neededItems(catalogue, booked)(kit.items);
    return needs.ok
      ? { items: bySku(needs.value), kind: "items" }
      : needs.error;
  };
};
