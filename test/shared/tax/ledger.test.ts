import { assertEquals, assertThrows, equal } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { assessTax } from "#shared/tax/assessment.ts";
import {
  ADDED_CHARGE_GROSS,
  REVISED_CHARGE_GROSS,
  TAX_BASES,
  TAX_EVENTS,
  TAX_NODES,
  TAX_POLICIES,
  type TaxMachineEvent,
  type TaxMachineState,
} from "#shared/tax/machine-spec.ts";
import type { TaxAssessment, TaxBasis, TaxPolicy } from "#shared/tax/types.ts";
import { exactShares } from "#test/shared/exact-shares.ts";

const assertCommand = (event: TaxMachineEvent) => {
  assertEquals(event.movesMoney, false);
  if (event.action !== "setting") {
    assertEquals(
      event.id,
      event.stale ? `${event.action}_stale` : event.action,
    );
    return;
  }
  const choice = TAX_POLICIES.find(({ id }) => `setting_${id}` === event.id);
  if (!choice) throw new Error(`No policy matches ${event.id}.`);
  assertEquals(event.policy, choice.policy);
  assertEquals(event.stale, false);
};

/** A remainder of at least half a penny adds one penny to the bill. */
const taxDue = (gross: bigint, policy: TaxPolicy): bigint => {
  if (policy.mode === "none") return 0n;
  const rate = BigInt(policy.rateBasisPoints);
  const divisor = policy.mode === "add_to_total" ? 10000n : 10000n + rate;
  const product = gross * rate;
  const roundUp = 2n * (product % divisor) >= divisor;
  return product / divisor + BigInt(roundUp);
};

const amounts = ({ lines, charges, modifiers }: TaxBasis) => [
  ...lines.map((line) => line.gross),
  ...charges.map((charge) => charge.gross),
  ...modifiers.map((modifier) => modifier.delta),
];

const assertAssessment = (
  actual: TaxAssessment,
  basis: TaxBasis,
  policy: TaxPolicy,
) => {
  assertEquals(actual.basis, basis);
  assertEquals(actual.policy, policy);
  const gross = amounts(basis);
  const listed = gross.reduce((total, item) => total + BigInt(item), 0n);
  const tax = taxDue(listed, policy);
  const billed = policy.mode === "add_to_total" ? listed + tax : listed;
  assertEquals(actual.taxableTotal, Number(listed));
  assertEquals(actual.taxAmount, Number(tax));
  assertEquals(actual.total, Number(billed));

  // A discount reduces the taxable total but never takes a share of VAT.
  const weights = gross.map((item) => Math.max(0, item));
  const shares =
    tax > 0n && policy.mode === "calculate_from_total"
      ? exactShares(weights, Number(tax))
      : weights.map(() => 0);
  assertEquals(
    actual.lines.map((line) => line.listingId),
    basis.lines.map((line) => line.listingId),
  );
  assertEquals(
    actual.modifiers.map((item) => item.modifierId),
    basis.modifiers.map((item) => item.modifierId),
  );
  assertEquals(actual.charges.length, basis.charges.length);
  const income = amounts(actual);
  assertEquals(
    income,
    gross.map((item, index) => item - shares[index]!),
  );
  assertEquals(
    income.reduce((n, item) => n + BigInt(item), tax),
    billed,
  );
};

const checkEvent = (state: TaxMachineState, event: TaxMachineEvent) => {
  const { booking, setting } = state;
  const { assessment, kind, revision } = booking;
  const { basis, policy } = assessment;
  const input = structuredClone(state);
  const { action } = event;
  const editsCharge = action === "charge" || action === "charge_add";
  if (event.stale || (editsCharge && kind === "refunded")) {
    const reason = event.stale
      ? "The booking tax assessment changed."
      : "A refunded booking keeps its tax.";
    assertThrows(() => event.run(input), Error, reason);
    assertEquals(input, state);
    return state;
  }
  const after = event.run(input);
  assertEquals(after.setting, action === "setting" ? event.policy : setting);
  if (kind === "refunded" || action === "setting") {
    assertEquals(after.booking, booking);
    return after;
  }
  if (action === "refund") {
    assertEquals(after.booking, {
      assessment,
      kind: "refunded",
      revision: revision + 1,
    });
    return after;
  }
  const charges = {
    charge: [{ gross: REVISED_CHARGE_GROSS }, ...basis.charges.slice(1)],
    charge_add: [...basis.charges, { gross: ADDED_CHARGE_GROSS }],
    save: basis.charges,
  }[action];
  const saved = action === "save" ? setting : policy;
  const changed = !equal(charges, basis.charges) || !equal(saved, policy);
  assertEquals(after.booking.kind, "active");
  assertEquals(after.booking.revision, revision + Number(changed));
  assertAssessment(after.booking.assessment, { ...basis, charges }, saved);
  return after;
};

describe("VAT on the original ticket, charge and modifier amounts", () => {
  it("allocates the exact pennies at each policy and at rounding boundaries", () => {
    for (const { policy } of TAX_POLICIES) {
      for (const { basis } of TAX_BASES) {
        assertAssessment(
          assessTax(basis, policy),
          { ...basis, charges: basis.charges ?? [] },
          policy,
        );
      }
    }
    for (const gross of [0, 1, 2, 3, 4, 2 ** 51]) {
      const basis = {
        charges: [{ gross }],
        lines: [{ gross: 2 ** 51, listingId: 7 }],
        modifiers: [],
      };
      for (const mode of ["calculate_from_total", "add_to_total"] as const) {
        const policy = { mode, rateBasisPoints: 2000 };
        assertAssessment(assessTax(basis, policy), basis, policy);
      }
    }
  });

  it("refuses fractional or negative gross and a bill beyond safe whole pennies", () => {
    const policy = { mode: "add_to_total", rateBasisPoints: 1 } as const;
    for (const gross of [-1, 0.5, Number.MAX_SAFE_INTEGER]) {
      const basis = { lines: [{ gross, listingId: 1 }], modifiers: [] };
      assertThrows(() => assessTax(basis, policy), v.ValiError);
    }
  });

  it("keeps both charges through a policy change, repeated save and refund", () => {
    const basis = {
      charges: [{ gross: 333 }],
      lines: [{ gross: 1000, listingId: 1 }],
      modifiers: [],
    };
    const policy = { mode: "none" } as const;
    const initial: TaxMachineState = {
      booking: {
        assessment: assessTax(basis, policy),
        kind: "active",
        revision: 0,
      },
      setting: policy,
    };
    const sequence = [
      "setting_included",
      "charge_add",
      "charge",
      "charge",
      "save_stale",
      "save",
      "save",
      "setting_add",
      "refund",
      "charge",
      "charge_add",
      "save",
      "refund",
    ] as const;
    const final = sequence.reduce((state, id) => {
      const event = TAX_EVENTS.find((candidate) => candidate.id === id);
      if (!event) throw new Error(`No tax event has id ${id}.`);
      return checkEvent(state, event);
    }, initial);
    assertEquals(final.booking.revision, 4);
    assertEquals(final.booking.kind, "refunded");
    assertAssessment(
      final.booking.assessment,
      { ...basis, charges: [{ gross: 7 }, { gross: 11 }] },
      { mode: "calculate_from_total", rateBasisPoints: 2000 },
    );
  });

  for (const event of TAX_EVENTS) {
    it(`${event.id} keeps the right assessment, setting and revision`, () => {
      assertCommand(event);
      for (const node of TAX_NODES) {
        for (const { state } of node.reps) checkEvent(state, event);
      }
    });
  }
});
