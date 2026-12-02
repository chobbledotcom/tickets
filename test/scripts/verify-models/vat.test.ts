import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { vatModel, vatModelData } from "#scripts/verify-models/vat.ts";
import { assessTax } from "#shared/tax/assessment.ts";
import {
  TAX_EVENTS,
  type TaxEventId,
  type TaxMachineEvent,
  type TaxMachineState,
} from "#shared/tax/machine-spec.ts";
import { records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";

type Corruption = {
  name: string;
  eventId: TaxEventId;
  run: (
    input: TaxMachineState,
    actual: TaxMachineEvent["run"],
  ) => TaxMachineState;
};
const corruptions: readonly Corruption[] = [
  {
    eventId: "setting_add",
    name: "historical",
    run: (input, actual) => {
      const output = actual(input);
      output.booking.assessment.total += 1;
      return output;
    },
  },
  { eventId: "save_stale", name: "stale", run: (input) => input },
  {
    eventId: "save",
    name: "basis",
    run: (input, actual) => {
      const output = actual(input);
      output.booking.assessment.basis.lines[0]!.gross += 1;
      return output;
    },
  },
  {
    eventId: "save",
    name: "terminal",
    run: (input, actual) => {
      const output = actual(input);
      output.booking.kind = "active";
      return output;
    },
  },
  {
    eventId: "save",
    name: "replay",
    run: (input, actual) => {
      const output = actual(input);
      output.booking.revision += 1;
      return output;
    },
  },
  {
    eventId: "charge",
    name: "charge basis",
    run: (input, actual) => {
      const output = actual(input);
      const { assessment } = output.booking;
      const charges = [{ gross: assessment.basis.charges[0]!.gross + 1 }];
      return {
        ...output,
        booking: {
          ...output.booking,
          assessment: {
            ...assessment,
            basis: { ...assessment.basis, charges },
          },
        },
      };
    },
  },
  {
    eventId: "charge_add",
    name: "added charge at the setting",
    run: (input, actual) => {
      const output = actual(input);
      return {
        ...output,
        booking: {
          ...output.booking,
          assessment: assessTax(output.booking.assessment.basis, input.setting),
        },
      };
    },
  },
  {
    eventId: "charge",
    name: "refunded charge",
    // Accept the change everywhere: a refunded sale must refuse it.
    run: ({ booking, setting }) => ({ booking, setting }),
  },
  {
    eventId: "save",
    name: "rounding",
    run: (input, actual) => {
      const output = actual(input);
      output.booking.assessment.total += 1;
      return output;
    },
  },
];

const { data: registeredVatData, controls } = registeredModel("VatLedger");

describe("VAT production-derived proof data", () => {
  it("covers every attempted event, including stale refusals and independent settings", async () => {
    const model = vatModel();
    const attempts = records(await registeredVatData(), "VatAttempts");
    expect(
      attempts.some(
        (attempt) => attempt.eventId === "save_stale" && !attempt.accepted,
      ),
    ).toBe(true);
    expect(model.attempts.every((attempt) => attempt.safe)).toBe(true);
    expect(attempts.every((attempt) => attempt.safe)).toBe(true);
    for (const event of TAX_EVENTS)
      expect(attempts.some((attempt) => attempt.eventId === event.id)).toBe(
        true,
      );
  });

  it("the historical assessment control violates assessment correctness on a settings change", async () => {
    const clean = records(await registeredVatData(), "VatAttempts");
    const corrupted = records(await controls[0].data(), "VatAttempts");
    const unsafe = corrupted.filter((attempt) => !attempt.assessmentCorrect);
    expect(
      unsafe.find((attempt) => attempt.sourceState === "active"),
    ).toMatchObject({
      accepted: true,
      assessmentCorrect: false,
      eventId: "setting_add",
      safe: false,
      targetState: "active",
    });
    expect(
      corrupted.map((attempt) =>
        attempt.assessmentCorrect
          ? attempt
          : { ...attempt, assessmentCorrect: true, safe: true },
      ),
    ).toEqual(clean);
  });

  it("the refunded charge control violates refusal correctness", async () => {
    const clean = records(await registeredVatData(), "VatAttempts");
    const control = controls.find(
      (candidate) => candidate.name === "a charge change on a refunded sale",
    );
    if (!control) throw new Error("Missing refunded charge control");
    const corrupted = records(await control.data(), "VatAttempts");
    const refusedRefundedCharges = clean.filter(
      (attempt) =>
        attempt.eventId === "charge" &&
        attempt.sourceState === "refunded" &&
        !attempt.accepted,
    );
    const unsafe = corrupted.filter((attempt) => !attempt.refusalCorrect);
    // The facts form a TLA set, so equal verdicts share one record.
    expect(refusedRefundedCharges).toHaveLength(1);
    expect(unsafe).toEqual(
      refusedRefundedCharges.map((attempt) => ({
        ...attempt,
        accepted: true,
        refusalCorrect: false,
        safe: false,
      })),
    );
  });

  for (const corruption of corruptions) {
    it(`retains unsafe ${corruption.name} results in emitted facts`, async () => {
      const event = TAX_EVENTS.find(
        (candidate) => candidate.id === corruption.eventId,
      );
      if (!event) throw new Error("Missing event");
      const actual = event.run;
      using _run = stub(event, "run", (input) => corruption.run(input, actual));
      const model = vatModel();
      expect(model.attempts.some((attempt) => !attempt.safe)).toBe(true);
      expect(
        records(await vatModelData(model), "VatAttempts").some(
          (attempt) => !attempt.safe,
        ),
      ).toBe(true);
    });
  }
});
