import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { assessTax } from "#shared/tax/assessment.ts";
import {
  reassessTax,
  refundTax,
  sameTaxPolicy,
  setTaxCharges,
  TAX_STATE_KINDS,
  type TaxState,
} from "#shared/tax/transitions.ts";
import { NO_TAX, type TaxPolicy } from "#shared/tax/types.ts";

const basis = { lines: [{ gross: 1000, listingId: 1 }], modifiers: [] };
const atTwenty: TaxPolicy = { mode: "add_to_total", rateBasisPoints: 2000 };
const atTen: TaxPolicy = { mode: "add_to_total", rateBasisPoints: 1000 };
const includedAtTwenty: TaxPolicy = {
  mode: "calculate_from_total",
  rateBasisPoints: 2000,
};

const assessed = (
  kind: TaxState["kind"],
  revision: number,
  policy: TaxPolicy,
): TaxState => ({ assessment: assessTax(basis, policy), kind, revision });

describe("tax assessment transitions", () => {
  it("names the two states", () => {
    expect(TAX_STATE_KINDS).toEqual(["active", "refunded"]);
  });

  it("tells two policies apart", () => {
    expect(sameTaxPolicy(NO_TAX, NO_TAX)).toBe(true);
    expect(sameTaxPolicy(atTwenty, atTwenty)).toBe(true);
    expect(sameTaxPolicy(atTwenty, atTen)).toBe(false);
    expect(sameTaxPolicy(atTwenty, includedAtTwenty)).toBe(false);
    expect(sameTaxPolicy(NO_TAX, atTwenty)).toBe(false);
    expect(sameTaxPolicy(atTwenty, NO_TAX)).toBe(false);
  });

  it("refuses a save against an older revision", () => {
    expect(() =>
      reassessTax(assessed("active", 2, NO_TAX), atTwenty, 1),
    ).toThrow("The booking tax assessment changed. Reload the attendee.");
  });

  it("keeps a refunded assessment as it is", () => {
    const refunded = assessed("refunded", 3, NO_TAX);

    expect(reassessTax(refunded, atTwenty, 3)).toEqual({
      after: refunded,
      before: refunded,
      kind: "unchanged",
    });
  });

  it("keeps an assessment whose policy did not change", () => {
    const active = assessed("active", 3, atTwenty);

    expect(reassessTax(active, atTwenty, 3)).toEqual({
      after: active,
      before: active,
      kind: "unchanged",
    });
  });

  it("reassesses a save that changes the policy", () => {
    const active = assessed("active", 3, NO_TAX);

    expect(reassessTax(active, atTwenty, 3)).toEqual({
      after: {
        assessment: assessTax(basis, atTwenty),
        kind: "active",
        revision: 4,
      },
      before: active,
      kind: "reassessed",
    });
  });

  it("refuses a refund against an older revision", () => {
    expect(() => refundTax(assessed("active", 2, NO_TAX), 1)).toThrow(
      "The booking tax assessment changed. Reload the refund.",
    );
  });

  it("leaves an assessment that is already refunded", () => {
    const refunded = assessed("refunded", 3, NO_TAX);

    expect(refundTax(refunded, 3)).toBe(refunded);
  });

  it("closes an active assessment", () => {
    const active = assessed("active", 3, atTwenty);

    expect(refundTax(active, 3)).toEqual({
      assessment: active.assessment,
      kind: "refunded",
      revision: 4,
    });
  });

  describe("setTaxCharges", () => {
    const charged = {
      charges: [{ gross: 300 }, { gross: 500 }],
      ...basis,
    };
    const withCharges = (
      kind: TaxState["kind"],
      policy: TaxPolicy,
    ): TaxState => ({
      assessment: assessTax(charged, policy),
      kind,
      revision: 2,
    });

    it("changes a charge, or adds one, at the booking's own policy", () => {
      const active = withCharges("active", includedAtTwenty);
      for (const charges of [
        [{ gross: 300 }, { gross: 900 }],
        [{ gross: 300 }, { gross: 500 }, { gross: 700 }],
      ]) {
        expect(setTaxCharges(active, charges, 2)).toEqual({
          after: {
            assessment: assessTax({ ...charged, charges }, includedAtTwenty),
            kind: "active",
            revision: 3,
          },
          before: active,
          kind: "reassessed",
        });
      }
    });

    it("keeps a removed charge in its place as zero", () => {
      const after = setTaxCharges(
        withCharges("active", atTwenty),
        [{ gross: 0 }, { gross: 500 }],
        2,
      ).after.assessment;
      expect(after.basis.charges).toEqual([{ gross: 0 }, { gross: 500 }]);
      expect(after.total).toBe(1800);
    });

    it("keeps an assessment whose charges did not change", () => {
      const active = withCharges("active", atTwenty);
      expect(setTaxCharges(active, charged.charges, 2)).toEqual({
        after: active,
        before: active,
        kind: "unchanged",
      });
    });

    it("refuses an older revision, a refunded booking and a dropped charge", () => {
      for (const [kind, charges, revision, message] of [
        [
          "active",
          charged.charges,
          1,
          "The booking tax assessment changed. Reload the attendee.",
        ],
        ["refunded", charged.charges, 2, "A refunded booking keeps its tax."],
        [
          "active",
          [{ gross: 300 }],
          2,
          "A taxed charge keeps its place in the booking's tax.",
        ],
      ] as const) {
        expect(() =>
          setTaxCharges(withCharges(kind, atTwenty), charges, revision),
        ).toThrow(message);
      }
    });
  });
});
