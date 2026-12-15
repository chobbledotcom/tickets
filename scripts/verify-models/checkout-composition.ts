/** The checkout composition checker data: every pass fact and every order
 *  fact comes from the production pricing functions, so a slip in the
 *  composition rules makes the checker reject the derived facts. The
 *  largest-remainder split itself stays with LargestRemainderSplit.tla; the
 *  discount facts below consume its exactness. The negative controls live in
 *  composition-corruptions.ts. */

import { iterateUntil, sum } from "#fp";
import {
  concatFactTables,
  type ModelDataSource,
  type TlaFact,
  tlaRecordModuleFor,
} from "#scripts/verify-models/data.ts";
import { feeSubtotalFor } from "#shared/booking-fee.ts";
import {
  allocateDiscount,
  type ModifierApplication,
  priceCheckout,
  ticketPaymentBreakdown,
} from "#shared/checkout-pricing.ts";
import type {
  CheckoutIntent,
  CheckoutItem,
  ModifierSpec,
} from "#shared/payments.ts";
import {
  modifierCoversListing,
  modifierDelta,
} from "#shared/price-modifier.ts";

/** One order's final facts for the checker: the composition totals and the
 *  fee basis. `subtotal` is the generator's own composition result;
 *  `feeSubtotal` is the basis production recorded, so the checker sees a
 *  fee charged on any other subtotal. */
/* jscpd:ignore-start -- static TLA record field type tables, not code */
export const orderFields = {
  baseLineTotal: "Int",
  extraTotal: "Int",
  feeCount: "Int",
  feeSubtotal: "Int",
  lineTotal: "Int",
  numPasses: "Int",
  orderTag: "Str",
  remainingBalance: "Int",
  subtotal: "Int",
  total: "Int",
} as const;

/** One modifier pass's facts. `scopedSubtotal` is the base production
 *  recorded on the application; `origSubtotal` is the pre-modifier base the
 *  generator derives itself, so the checker sees any compounding.
 *  `currentSubtotal` is the in-scope price sum the discount clamps against.
 *  `added` is the extra charge an add pass contributes. */
export const passFields = {
  added: "Int",
  currentSubtotal: "Int",
  kind: "Str",
  orderTag: "Str",
  origSubtotal: "Int",
  passIndex: "Int",
  removed: "Int",
  requested: "Int",
  scopedSubtotal: "Int",
} as const;

/** One ticket unit a discount pass reduces: its price before and after. */
export const unitFields = {
  orderTag: "Str",
  passIndex: "Int",
  price: "Int",
  reduced: "Int",
  unitIndex: "Int",
} as const;

export type OrderFact = TlaFact<typeof orderFields>;
export type PassFact = TlaFact<typeof passFields>;
export type UnitFact = TlaFact<typeof unitFields>;
/* jscpd:ignore-end */

export type CompositionFacts = {
  readonly orderFacts: readonly OrderFact[];
  readonly passFacts: readonly PassFact[];
  readonly unitFacts: readonly UnitFact[];
};

/** One representative order the composition covers. */
type Scenario = {
  readonly items: readonly CheckoutItem[];
  readonly modifiers: readonly ModifierSpec[];
  readonly reservationAmount?: string;
  readonly sampleTag: string;
};

/** One bookable path in an order. */
const seat = (
  unitPrice: number,
  quantity: number,
  listingId = 1,
): CheckoutItem => ({
  listingId,
  name: "Seat",
  quantity,
  slug: "seat",
  unitPrice,
});

/** One modifier spec for an order. */
const pass = (
  kind: ModifierSpec["kind"],
  value: number,
  overrides: Partial<ModifierSpec> = {},
): ModifierSpec => ({
  id: 1,
  kind,
  listingIds: null,
  name: "Modifier",
  quantity: 1,
  trigger: "automatic",
  value,
  ...overrides,
});

/** The two-seat cart the whole-order scenarios share. */
const twoSeats = [seat(1000, 2)] as const;

/** The two-listing cart the scoped scenarios share. */
const twoListings = [seat(1000, 2), seat(1000, 1, 2)] as const;

/** The discounted two-seat order whose reservation variant keeps a balance. */
const discountedTickets: Scenario = {
  items: twoSeats,
  modifiers: [pass("fixed", -200)],
  sampleTag: "a discount reduces the tickets",
};

/** The representative orders: every pass kind and value shape, a scoped
 *  discount and a scoped add-on, a discount that outruns its units, and
 *  reservations with and without modifiers. The generator test pins the
 *  facts each order must produce. */
export const SCENARIOS: readonly Scenario[] = [
  {
    items: [seat(1000, 1)],
    modifiers: [],
    sampleTag: "a single ticket",
  },
  {
    items: twoSeats,
    modifiers: [pass("fixed", 500)],
    sampleTag: "an add-on raises the order",
  },
  discountedTickets,
  {
    items: twoSeats,
    modifiers: [pass("fixed", -200), pass("fixed", -100)],
    sampleTag: "modifiers never compound",
  },
  {
    items: [seat(500, 1)],
    modifiers: [pass("fixed", -1000)],
    sampleTag: "a discount that exceeds the units",
  },
  {
    items: twoListings,
    modifiers: [pass("fixed", -100, { listingIds: [1] })],
    sampleTag: "a scoped discount leaves other listings alone",
  },
  {
    items: twoSeats,
    modifiers: [],
    reservationAmount: "10%",
    sampleTag: "a reservation keeps a balance",
  },
  {
    items: [seat(1000, 1)],
    modifiers: [pass("percent", 0)],
    sampleTag: "a zero modifier changes nothing",
  },
  {
    items: twoSeats,
    modifiers: [pass("percent", -10)],
    sampleTag: "a percent discount scales with the subtotal",
  },
  {
    items: twoSeats,
    modifiers: [pass("multiply", 0.8)],
    sampleTag: "a multiplier reduces the tickets",
  },
  {
    items: twoSeats,
    modifiers: [pass("fixed", -200, { quantity: 2 })],
    sampleTag: "a modifier quantity scales the discount",
  },
  {
    ...discountedTickets,
    reservationAmount: "10%",
    sampleTag: "a reservation with a discount keeps a balance",
  },
  {
    items: twoListings,
    modifiers: [pass("fixed", 300, { listingIds: [1] })],
    sampleTag: "a scoped add-on raises one listing",
  },
];

/** One work unit while the passes run: its listing for scope, its original
 *  price, and its running charged price. */
type WorkUnit = {
  readonly listingId: number;
  readonly orig: number;
  readonly price: number;
};

/** Explode an order's items into one work unit per ticket. */
const toUnits = (items: readonly CheckoutItem[]): WorkUnit[] =>
  items.flatMap((item) =>
    Array.from({ length: item.quantity }, () => ({
      listingId: item.listingId,
      orig: item.unitPrice,
      price: item.unitPrice,
    })),
  );

/** The pricing intent of one scenario. The contact fields are never read by
 *  the pricing functions; the type needs them. */
const intentFor = (
  scenario: Scenario,
  modifiers: readonly ModifierSpec[],
): CheckoutIntent => ({
  address: "",
  date: null,
  email: "buyer@example.com",
  items: [...scenario.items],
  modifiers: [...modifiers],
  name: "Buyer",
  phone: "",
  reservationAmount: scenario.reservationAmount,
  special_instructions: "",
});

/** One modifier pass applied to the work units: the pass fact, the units a
 *  reduce pass touches, the pass's extra charge, and the reduced units. */
const applyPass = (
  work: readonly WorkUnit[],
  spec: ModifierSpec,
  application: ModifierApplication,
  orderTag: string,
  passIndex: number,
): {
  addExtra: number;
  passFact: PassFact;
  units: readonly UnitFact[];
  work: readonly WorkUnit[];
} => {
  /* jscpd:ignore-start -- independent TLA oracle mirrors production modifier delta */
  const scoped = work.filter((unit) =>
    modifierCoversListing(spec.listingIds, unit.listingId),
  );
  const baseSubtotal = sum(scoped.map((unit) => unit.orig));
  const delta = modifierDelta(baseSubtotal, spec.kind, spec.value);
  /* jscpd:ignore-end */
  const kind = delta > 0 ? "add" : delta < 0 ? "reduce" : "zero";
  const requested = kind === "reduce" ? -delta * spec.quantity : 0;
  const currentSubtotal = sum(scoped.map((unit) => unit.price));
  if (kind === "reduce") {
    const reduced = allocateDiscount(
      scoped.map((unit) => unit.price),
      requested,
    );
    const removed = currentSubtotal - sum(reduced);
    const units: UnitFact[] = scoped.map((unit, unitIndex) => ({
      orderTag,
      passIndex,
      price: unit.price,
      reduced: reduced[unitIndex]!,
      unitIndex: unitIndex + 1,
    }));
    const reducedByUnit = new Map(
      scoped.map((unit, index) => [unit, reduced[index]!]),
    );
    return {
      addExtra: 0,
      passFact: {
        added: 0,
        currentSubtotal,
        kind,
        orderTag,
        origSubtotal: baseSubtotal,
        passIndex,
        removed,
        requested,
        scopedSubtotal: application.scopedSubtotal,
      },
      units,
      work: work.map((unit) => {
        const nextPrice = reducedByUnit.get(unit);
        return nextPrice === undefined ? unit : { ...unit, price: nextPrice };
      }),
    };
  }
  const addExtra = kind === "add" ? delta * spec.quantity : 0;
  return {
    addExtra,
    passFact: {
      added: addExtra,
      currentSubtotal,
      kind,
      orderTag,
      origSubtotal: baseSubtotal,
      passIndex,
      removed: 0,
      requested,
      scopedSubtotal: application.scopedSubtotal,
    },
    units: [],
    work,
  };
};

type AppliedPass = ReturnType<typeof applyPass>;

const runPasses = (
  scenario: Scenario,
  applications: readonly ModifierApplication[],
): readonly AppliedPass[] =>
  iterateUntil(
    {
      index: 0,
      results: [] as readonly AppliedPass[],
      work: toUnits(scenario.items) as readonly WorkUnit[],
    },
    ({ index, results, work }) => {
      const spec = scenario.modifiers[index];
      if (spec === undefined) return { done: true, value: results };
      // Production records one application per spec, in spec order.
      const applied = applyPass(
        work,
        spec,
        applications[index]!,
        scenario.sampleTag,
        index + 1,
      );
      return {
        done: false,
        next: {
          index: index + 1,
          results: [...results, applied],
          work: applied.work,
        },
      };
    },
  );

/** One scenario's derived facts: its passes, the units each reduce pass
 *  touches, and its final order totals. */
const factsFor = (scenario: Scenario): CompositionFacts => {
  const intent = intentFor(scenario, scenario.modifiers);
  const order = priceCheckout(intent);
  const appliedPasses = runPasses(scenario, order.modifierApplications);
  const addExtraTotal = sum(appliedPasses.map((applied) => applied.addExtra));
  const removedTotal = sum(
    appliedPasses.map((applied) => applied.passFact.removed),
  );
  const fees = order.extras.filter((extra) => extra.key === "fee");
  const subtotal = feeSubtotalFor(intent) + addExtraTotal - removedTotal;
  // The fee basis production itself recorded: the configured fee subtotal
  // plus the net change its own applications report.
  const feeBasis =
    feeSubtotalFor(intent) +
    sum(order.modifierApplications.map((application) => application.delta));
  return {
    orderFacts: [
      {
        baseLineTotal: sum(
          scenario.items.map((item) => item.unitPrice * item.quantity),
        ),
        extraTotal: sum(
          order.extras.map((extra) => extra.amount * extra.quantity),
        ),
        feeCount: fees.length,
        feeSubtotal: feeBasis,
        lineTotal: sum(
          order.lines.map((line) => line.chargedUnitAmount * line.quantity),
        ),
        numPasses: scenario.modifiers.length,
        orderTag: scenario.sampleTag,
        remainingBalance: ticketPaymentBreakdown(intent).remainingBalance,
        subtotal,
        total: order.total,
      },
    ],
    passFacts: appliedPasses.map((applied) => applied.passFact),
    unitFacts: appliedPasses.flatMap((applied) => applied.units),
  };
};

/** Every scenario's facts, in scenario order. */
export const compositionFacts = (): CompositionFacts =>
  concatFactTables(
    ["orderFacts", "passFacts", "unitFacts"],
    SCENARIOS.map(factsFor),
  );

export const checkoutCompositionData = tlaRecordModuleFor(
  "CheckoutCompositionData",
  ["Orders", orderFields],
  ["Passes", passFields],
  ["Units", unitFields],
);

/** The generated checker data for the clean proof. */
export const checkoutCompositionModelData: ModelDataSource = async () => {
  const { orderFacts, passFacts, unitFacts } = compositionFacts();
  return checkoutCompositionData(orderFacts, passFacts, unitFacts);
};
