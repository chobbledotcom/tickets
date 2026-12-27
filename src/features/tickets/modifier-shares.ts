// effects: pure
/**
 * Split each order's modifier lines across the ticket cards that show its
 * bookings. A modifier leg belongs to the whole order, and a card is one
 * booking. A modifier follows the price of the tickets. A percentage charge
 * scales with their price, and a discount comes off each ticket in proportion
 * to its price. So a card's share follows its share of the order's ticket
 * income, the figure the card shows as its price.
 */

import type { TokenEntry } from "#features/tickets/token-utils.ts";
import { requiredMapValue, sum } from "#fp";
import { largestRemainderAllocation } from "#shared/largest-remainder.ts";
import { requireValue } from "#shared/required-value.ts";

/** One modifier's name and its signed change to a price. */
export type ModifierLine = { amount: number; name: string };

/** What decides each card's share of its order. That is the ticket income the
 *  card shows as its price. An order that earned nothing (a free booking with
 *  a charge) has no price to follow, so the count of tickets decides. */
const weightsFor = (entries: readonly TokenEntry[]): number[] => {
  const income = entries.map((entry) => Number(entry.attendee.price_paid));
  return sum(income) > 0
    ? income
    : entries.map((entry) => entry.attendee.quantity);
};

/** Split one order's amount across its cards. Largest remainder keeps every
 *  share a whole number of pennies, and the shares add up to the amount. */
const allocateAcrossOrder = (
  entries: readonly TokenEntry[],
  amount: number,
): Map<TokenEntry, number> => {
  const parts = largestRemainderAllocation(weightsFor(entries), amount);
  return new Map(
    entries.map((entry, index) => [
      entry,
      requireValue(parts[index], "Missing allocated order share"),
    ]),
  );
};

/** Split one order's modifiers across its cards. A share of zero changes no
 *  price, so the card omits it. */
const splitOrder = (
  entries: readonly TokenEntry[],
  modifiers: readonly ModifierLine[],
): Map<TokenEntry, ModifierLine[]> => {
  const allocated = modifiers.map((modifier) => ({
    name: modifier.name,
    parts: allocateAcrossOrder(entries, Math.abs(modifier.amount)),
    sign: Math.sign(modifier.amount),
  }));
  return new Map(
    entries.map((entry) => [
      entry,
      allocated.flatMap(({ name, parts, sign }) => {
        const amount = sign * requiredMapValue(parts, entry);
        return amount !== 0 ? [{ amount, name }] : [];
      }),
    ]),
  );
};

/** Run `split` on each order's cards and gather what it gives for every card. */
const splitByOrder = <Share>(
  entries: readonly TokenEntry[],
  split: (
    orderEntries: readonly TokenEntry[],
    order: string,
  ) => Map<TokenEntry, Share>,
): Map<TokenEntry, Share> =>
  new Map(
    [...Map.groupBy(entries, (entry) => entry.ledgerEventGroup)].flatMap(
      ([order, orderEntries]) => [...split(orderEntries, order)],
    ),
  );

/** The modifier lines each booking card shows. An order with no modifier legs
 *  has no entry in `modifiersByOrder`, so its cards show none. */
export const splitModifiersAcrossCards = (
  entries: readonly TokenEntry[],
  modifiersByOrder: ReadonlyMap<string, readonly ModifierLine[]>,
): Map<TokenEntry, ModifierLine[]> =>
  splitByOrder(entries, (orderEntries, order) =>
    splitOrder(orderEntries, modifiersByOrder.get(order) ?? []),
  );

/** Split one order's tax across its cards. A card with no share is absent. */
const splitOrderTax = (
  entries: readonly TokenEntry[],
  tax: number,
): Map<TokenEntry, number> =>
  new Map(
    [...allocateAcrossOrder(entries, tax)].filter(([, part]) => part > 0),
  );

/** The tax each booking card shows: its share of the tax that its order adds
 *  to the total. It follows the same weights as the modifier split, so the
 *  shares add up to the order's tax. */
export const splitTaxAcrossCards = (
  entries: readonly TokenEntry[],
  taxByOrder: ReadonlyMap<string, number>,
): Map<TokenEntry, number> =>
  splitByOrder(entries, (orderEntries, order) =>
    splitOrderTax(orderEntries, taxByOrder.get(order) ?? 0),
  );
