// effects: pure
/**
 * The deposit a public reservation pays up front. Three forms:
 *
 *   "10%"  → 10% of the full order total
 *   "10"   → 10 currency units (NOT minor units) for the whole order
 *   "10x"  → 10 currency units per item booked
 *
 * `"0"` is valid and is the default: reserve now, pay the balance later. The
 * value is validated before storage, so the calculation path assumes it parses.
 */

import { settingsRead } from "#db/settings/read.ts";
import { sumOf } from "#fp";
import { getDecimalPlaces, toMinorUnits } from "#shared/currency.ts";
import { largestRemainderAllocation } from "#shared/largest-remainder.ts";
import { itemAt, requireValue } from "#shared/required-value.ts";
import { RESERVATION_AMOUNT_HINT } from "#shared/reservation-amount-hint.ts";

export { RESERVATION_AMOUNT_HINT } from "#shared/reservation-amount-hint.ts";

/** A parsed reservation amount. `value` is the bare number (not minor units). */
export type ReservationAmount =
  | { kind: "percent"; value: number }
  | { kind: "flat"; value: number }
  | { kind: "perItem"; value: number };

const RESERVATION_AMOUNT_RE = /^(\d+(?:\.\d+)?)(%|x)?$/;

/** Digits after the decimal point in a numeric string (0 when there is none). */
const decimalPlaces = (numStr: string): number => {
  const dot = numStr.indexOf(".");
  return dot === -1 ? 0 : numStr.length - dot - 1;
};

/**
 * Parse a reservation-amount string into its kind and numeric value, or null
 * when malformed. Deliberately currency-tolerant for
 * {@link computeReservationDeposit}, which still handles values saved before
 * precision checks. Over-precise `flat` or `perItem` values parse and round in
 * `toMinorUnits` instead of dropping the deposit. Save-time precision is
 * enforced by {@link validateReservationAmount}.
 */
export const parseReservationAmount = (
  raw: string,
): ReservationAmount | null => {
  const match = RESERVATION_AMOUNT_RE.exec(raw.trim());
  if (!match) return null;
  // match[1] is `\d+(\.\d+)?`, so this always parses to a finite number.
  const value = Number.parseFloat(
    requireValue(match[1], "Reservation amount number missing"),
  );
  if (match[2] === "%") return { kind: "percent", value };
  if (match[2] === "x") return { kind: "perItem", value };
  return { kind: "flat", value };
};

/**
 * Validate a reservation-amount string for form input. Returns an error
 * message, or null when valid. Empty input is rejected — the field must be
 * filled in (use "0" for no deposit). A `flat` or `perItem` amount is
 * rejected on save if it exceeds the currency's decimal places (for example,
 * `"10.005"` in GBP). A `percent` keeps its precision (`"33.33%"`). The calc
 * path stays tolerant of any value already stored.
 */
export const validateReservationAmount = (raw: string): string | null => {
  const parsed = parseReservationAmount(raw);
  if (parsed === null) return RESERVATION_AMOUNT_HINT;
  if (parsed.kind === "percent") return null;
  const numStr = raw.trim().replace(/[%x]$/, "");
  return decimalPlaces(numStr) > getDecimalPlaces(settingsRead.currency)
    ? RESERVATION_AMOUNT_HINT
    : null;
};

/**
 * Parse `raw`, turn the parsed amount into a deposit via `fromParsed`, and
 * clamp the result to [0, max]. A malformed amount yields 0.
 */
const clampedDeposit = (
  raw: string,
  max: number,
  fromParsed: (parsed: ReservationAmount) => number,
): number => {
  const parsed = parseReservationAmount(raw);
  if (!parsed) return 0;
  return Math.max(0, Math.min(fromParsed(parsed), max));
};

/**
 * Compute the deposit (in minor units) a reservation must pay up front,
 * given the full order price (minor units) and the total quantity of items.
 * The result is clamped to [0, fullPriceMinor] — a deposit never exceeds the
 * full price, and a malformed amount yields 0.
 */
export const computeReservationDeposit = (
  raw: string,
  fullPriceMinor: number,
  totalQuantity: number,
): number =>
  clampedDeposit(raw, fullPriceMinor, (parsed) =>
    parsed.kind === "percent"
      ? Math.round((fullPriceMinor * parsed.value) / 100)
      : parsed.kind === "perItem"
        ? toMinorUnits(parsed.value) * totalQuantity
        : toMinorUnits(parsed.value),
  );

export type ReservationAllocationItem = {
  unitPrice: number;
  quantity: number;
};

export type ReservationAllocatedLine = {
  itemIndex: number;
  chargedUnitAmount: number;
  quantity: number;
};

export type ReservationDepositAllocation = {
  lines: ReservationAllocatedLine[];
};

type AllocationUnit = {
  itemIndex: number;
  capacity: number;
  originalIndex: number;
};

/**
 * Allocate an order-level reservation deposit exactly across individual ticket
 * units. The intended total still comes from `computeReservationDeposit`. This
 * helper only decides where each minor unit lands. Allocation is proportional
 * to unit price, floors fractional shares, then assigns leftover minor units to
 * the largest remainders with cart order as the stable tie-breaker.
 */
export const allocateReservationDeposit = (
  raw: string,
  items: readonly ReservationAllocationItem[],
): ReservationDepositAllocation => {
  const units: AllocationUnit[] = items.flatMap((item, itemIndex) =>
    Array.from({ length: Math.max(0, item.quantity) }, (_, unitIndex) => ({
      capacity: Math.max(0, item.unitPrice),
      itemIndex,
      originalIndex:
        sumOf((i: ReservationAllocationItem) => Math.max(0, i.quantity))(
          items.slice(0, itemIndex),
        ) + unitIndex,
    })),
  );
  const fullSubtotal = sumOf((unit: AllocationUnit) => unit.capacity)(units);
  const total = computeReservationDeposit(raw, fullSubtotal, units.length);
  if (units.length === 0) {
    return { lines: [] };
  }
  const allocations =
    total === 0 || fullSubtotal === 0
      ? units.map(() => 0)
      : total === fullSubtotal
        ? units.map((unit) => unit.capacity)
        : allocateProportionally(units, total);
  const lineKey = (itemIndex: number, amount: number) =>
    `${itemIndex}:${amount}`;
  const grouped = new Map<
    string,
    { itemIndex: number; chargedUnitAmount: number; quantity: number }
  >();
  for (const [index, amount] of allocations.entries()) {
    const unit = itemAt(units, index, "Missing allocation unit");
    const key = lineKey(unit.itemIndex, amount);
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += 1;
    } else {
      grouped.set(key, {
        chargedUnitAmount: amount,
        itemIndex: unit.itemIndex,
        quantity: 1,
      });
    }
  }
  return {
    lines: [...grouped.values()].sort(
      (a, b) =>
        a.itemIndex - b.itemIndex || b.chargedUnitAmount - a.chargedUnitAmount,
    ),
  };
};

const allocateProportionally = (
  units: AllocationUnit[],
  total: number,
): number[] =>
  largestRemainderAllocation(
    units.map((unit) => unit.capacity),
    total,
    {
      canReceive: (index, floor) =>
        floor < itemAt(units, index, "Missing allocation unit").capacity,
      tieBreaker: (index) =>
        itemAt(units, index, "Missing allocation unit").originalIndex,
    },
  );
