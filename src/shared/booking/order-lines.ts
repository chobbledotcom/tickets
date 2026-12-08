import { effectivePrice } from "#booking/price-tree.ts";
import {
  type BookingNode,
  type BookingTree,
  nodeFixedQuantity,
} from "#booking/tree.ts";
import { requiredMapValue, sumByKey } from "#fp";
import { type CheckoutItem, checkoutItem } from "#shared/payments.ts";
import type { PurchaseContext } from "#shared/purchase-unit.ts";

/**
 * Build an order's checkout lines from the booking tree: one line per booked
 * top-level path, plus one line per folded child listing. A package member
 * node carries its package group id. A standalone node carries none. A listing
 * booked through overlapping packages or its own standalone row gets one line
 * per path. Each line uses its own price rule and becomes its own booking row,
 * so overlapping bundles never restrict booking. Pure: the caller resolves the
 * tree, quantities, and prices.
 */

/** The package a member node books through, or undefined for any other node. */
const nodePackageGroupId = (node: BookingNode): number | undefined =>
  node.edgeRef.kind === "group_member" && node.quantityRule.kind === "FIXED"
    ? node.edgeRef.groupId
    : undefined;

/** Resolve each top-level node's booked quantity by nodeKey. A package member
 * node books its fixed per-package quantity times its package count. A
 * standalone node books its listing's chosen quantity. This is the per-path
 * counterpart of the aggregate quantities map. */
export const nodeQuantitiesFor = (
  tree: BookingTree,
  standaloneQuantities: ReadonlyMap<number, number>,
  packageCounts: ReadonlyMap<number, number>,
): Map<string, number> => {
  const byNodeKey = new Map<string, number>();
  for (const node of tree.nodes) {
    const packageGroupId = nodePackageGroupId(node);
    byNodeKey.set(
      node.nodeKey,
      packageGroupId === undefined
        ? (standaloneQuantities.get(node.listingId) ?? 0)
        : nodeFixedQuantity(node) * (packageCounts.get(packageGroupId) ?? 0),
    );
  }
  return byNodeKey;
};

/** Sum per-node quantities into the per-listing aggregate that capacity
 * checks, the child fold, and questions read. A listing booked through two
 * paths counts all units from both paths. Zero-total listings are omitted,
 * matching the parsed-quantities convention. */
export const aggregateNodeQuantities = (
  tree: BookingTree,
  nodeQuantities: ReadonlyMap<string, number>,
): Map<number, number> => {
  const booked = tree.nodes
    .map((node) => ({
      listingId: node.listingId,
      quantity: nodeQuantities.get(node.nodeKey) ?? 0,
    }))
    // Zero-total listings are omitted, matching the parsed-quantities convention.
    .filter((line) => line.quantity > 0);
  return sumByKey<{ listingId: number; quantity: number }, number>(
    (line) => line.listingId,
    (line) => line.quantity,
  )(booked);
};

/** One child node per child listing id. Child facets come from the listing
 * alone, so the first node for an id stands for them all. */
const childNodesByListingId = (tree: BookingTree): Map<number, BookingNode> => {
  const byId = new Map<number, BookingNode>();
  for (const node of tree.nodes) {
    for (const child of node.children) {
      if (!byId.has(child.listingId)) byId.set(child.listingId, child);
    }
  }
  return byId;
};

/** Build the order's checkout lines. `nodeQuantities` holds each top-level
 *  node's booked quantity by nodeKey. `foldedQuantities` holds the per-listing
 *  aggregate of top-level paths plus folded children. Each child line gets the
 *  units the other lines do not cover. A child listing keeps one line for all
 *  its units, including folded units and any `bookable_alone` standalone row.
 *  The create paths split a child line by the fold allocations. Emitting a
 *  second line for the same listing causes double-counted folded units.
 *  `customPrices` carries pay-more inputs and QR overrides by listing id.
 *  `purchase` decides what one booked unit buys, so the lines state the term
 *  the buyer chose. */
export const buildOrderLines = (
  tree: BookingTree,
  nodeQuantities: ReadonlyMap<string, number>,
  foldedQuantities: ReadonlyMap<number, number>,
  customPrices: ReadonlyMap<number, number>,
  dayCount: number,
  purchase: PurchaseContext,
): CheckoutItem[] => {
  const childById = childNodesByListingId(tree);
  const pathLines = tree.nodes.flatMap((node): CheckoutItem[] => {
    const quantity = nodeQuantities.get(node.nodeKey) ?? 0;
    if (quantity <= 0 || childById.has(node.listingId)) return [];
    const packageGroupId = nodePackageGroupId(node);
    return [
      {
        ...checkoutItem(
          node.listing,
          quantity,
          effectivePrice(node.priceRule, node.listing, customPrices, dayCount),
          purchase,
        ),
        ...(packageGroupId === undefined ? {} : { packageGroupId }),
      },
    ];
  });
  // Whatever the fold booked beyond the emitted lines is child units.
  const emittedByListingId = new Map<number, number>();
  for (const line of pathLines) {
    emittedByListingId.set(
      line.listingId,
      (emittedByListingId.get(line.listingId) ?? 0) + line.quantity,
    );
  }
  const childLines = [...foldedQuantities].flatMap(
    ([listingId, total]): CheckoutItem[] => {
      const quantity = total - (emittedByListingId.get(listingId) ?? 0);
      if (quantity <= 0) return [];
      // Every folded listing beyond the emitted lines is some parent's
      // child, so its node is always present here.
      const child = requiredMapValue(childById, listingId);
      return [
        checkoutItem(
          child.listing,
          quantity,
          effectivePrice(
            child.priceRule,
            child.listing,
            customPrices,
            dayCount,
          ),
          purchase,
        ),
      ];
    },
  );
  return [...pathLines, ...childLines];
};
