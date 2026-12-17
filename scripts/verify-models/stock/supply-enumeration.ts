import { sumOf } from "#fp";
import type { SupplyScenario } from "#scripts/verify-models/stock/supply-scenarios.ts";
import { requireValue } from "#shared/required-value.ts";
import type { ProposedPick } from "#shared/stock/plan/result.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { JUNE_SAT, JUNE_SUN } from "#test-utils/stock-fixtures.ts";

/** Use the inclusive dates of the request, not the production calendar. */
export const heldOn = (
  entry: SupplyScenario,
  itemId: number,
  day: DateString,
) =>
  sumOf((hold: SupplyScenario["holds"][number]) =>
    hold.stockItemId === itemId && hold.firstDay <= day && day <= hold.lastDay
      ? hold.quantity
      : 0,
  )(entry.holds);

/** Keep order, item and quantity together. Equal totals can hide a swap. */
export const pickSignature = (picks: readonly ProposedPick[]) =>
  picks
    .map((p) => `${p.listingAttendeeId}:${p.stockItemId}:${p.quantity}`)
    .toSorted()
    .join(",");

/** The selected plans have one open pool place on line 1. Line 2, if
 * present, requires A. Each fixed unit already fills one pool place.
 * Only the new roots need accessories in this domain. */
type Root = ProposedPick & {
  readonly window: {
    readonly startDay: DateString;
    readonly endDay: DateString;
  };
};
const rootsFor = (entry: SupplyScenario, choice: number) =>
  entry.bookings.map((booking) => ({
    listingAttendeeId: booking.listingAttendeeId,
    quantity: 1,
    stockItemId: booking.listingAttendeeId === 1 ? choice : 1,
    window: requireValue(booking.window, "A plan must have dates"),
  }));

const dailyUnits = (rows: readonly Root[], id: number, day: DateString) =>
  sumOf((row: Root) =>
    row.stockItemId === id &&
    row.window.startDay <= day &&
    day < row.window.endDay
      ? row.quantity
      : 0,
  )(rows);

/** Enumerate roots before kit checks. A branch that uses A twice cannot
 * reduce the cable deficit of the only permitted pair. */
const branchesFor = (entry: SupplyScenario) => {
  const limits = [JUNE_SAT.startDay, JUNE_SUN.startDay].flatMap((day) =>
    entry.items.map(({ id, quantity }) => ({
      available: quantity - heldOn(entry, id, day),
      day,
      id,
    })),
  );
  const fullRoots = [1, 2].map((choice) => rootsFor(entry, choice));
  const occupied = entry.allocations.map((row) => ({
    ...row,
    window: requireValue(entry.bookings[0]?.window, "Missing pool order"),
  }));
  const possible = fullRoots.filter((roots) => {
    const all = [...occupied, ...roots];
    return limits.every(
      ({ day, id, available }) => dailyUnits(all, id, day) <= available,
    );
  });
  const branches = possible.map((roots) => {
    const extras = roots.flatMap((root) =>
      entry.kitLinks
        .filter(
          (link) =>
            link.parentItemId === root.stockItemId && link.requiredInKit,
        )
        .map((link) => ({
          ...root,
          quantity: link.quantityRequired,
          stockItemId: link.accessoryItemId,
        })),
    );
    const picks = [...roots, ...extras];
    const all = [...occupied, ...picks];
    const deficits = limits.map(({ day, id, available }) =>
      Math.max(0, dailyUnits(all, id, day) - available),
    );
    return { deficits, picks };
  });
  const common = limits.map(({ id, day }, index) => ({
    missing: Math.min(
      ...branches.map(({ deficits }) =>
        requireValue(deficits[index], "Missing daily deficit"),
      ),
    ),
    resource: `${day}:item:${id}`,
  }));
  return {
    deficit: common.find(({ missing }) => missing > 0),
    feasible: branches.filter(({ deficits }) => deficits.every((n) => n === 0)),
  };
};

/** The two alternatives are exhaustive for these one-level weekend kits. */
export const enumeratePlans = (entry: SupplyScenario) => {
  const results = entry.checkPlan ? branchesFor(entry) : null;
  const signatures = results?.feasible.map(({ picks }) => pickSignature(picks));
  return {
    enumFeasible: Boolean(signatures?.length),
    enumFirst: signatures?.[0] ?? "",
    enumMinShort: results?.deficit?.missing ?? 0,
    enumResource: results?.deficit?.resource ?? "",
    enumSecond: signatures?.[1] ?? "",
  };
};
