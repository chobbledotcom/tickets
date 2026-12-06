import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { resolvePurchaseUnit } from "#shared/purchase-unit.ts";
import { testListing } from "#test-utils/factories.ts";

describe("resolvePurchaseUnit", () => {
  it("counts an assigned-site plan's units in its initial term", () => {
    const plan = testListing({
      assignBuiltSite: true,
      initialSiteMonths: 3,
    });
    expect(resolvePurchaseUnit(plan, { renewal: false })).toEqual({
      kind: "months",
      monthsPerUnit: 3,
    });
  });

  it("counts a renewal tier's units in their months per unit", () => {
    const tier = testListing({
      hidden: true,
      monthsPerUnit: 2,
      purchaseOnly: true,
    });
    expect(resolvePurchaseUnit(tier, { renewal: true })).toEqual({
      kind: "months",
      monthsPerUnit: 2,
    });
  });

  it("counts an ordinary listing's units as tickets", () => {
    expect(resolvePurchaseUnit(testListing(), { renewal: false })).toEqual({
      kind: "tickets",
    });
  });

  it("keeps a retired plan on tickets once its flag is off", () => {
    const retired = testListing({
      assignBuiltSite: false,
      initialSiteMonths: 3,
    });
    expect(resolvePurchaseUnit(retired, { renewal: false })).toEqual({
      kind: "tickets",
    });
  });

  it("counts a renewal context's non-tier listings as tickets", () => {
    // A renewal page only offers qualifying tiers, so a listing that prices
    // no positive whole months per unit cannot be renewed: its units stay
    // what they are.
    for (const monthsPerUnit of [0, -1, 1.5]) {
      expect(
        resolvePurchaseUnit(
          { assignBuiltSite: false, monthsPerUnit },
          { renewal: true },
        ),
      ).toEqual({ kind: "tickets" });
    }
    expect(
      resolvePurchaseUnit(
        { assignBuiltSite: false, monthsPerUnit: undefined },
        { renewal: true },
      ),
    ).toEqual({ kind: "tickets" });
  });

  it("throws for an enabled plan that states no initial term", () => {
    const zeroed = testListing({
      assignBuiltSite: true,
      initialSiteMonths: 0,
    });
    expect(() => resolvePurchaseUnit(zeroed, { renewal: false })).toThrow(
      "assigned-site plan states no initial months",
    );
    const unstated = testListing({ assignBuiltSite: true });
    delete (unstated as { initial_site_months?: number }).initial_site_months;
    expect(() => resolvePurchaseUnit(unstated, { renewal: false })).toThrow(
      "assigned-site plan states no initial months",
    );
    const negative = testListing({
      assignBuiltSite: true,
      initialSiteMonths: -2,
    });
    expect(() => resolvePurchaseUnit(negative, { renewal: true })).toThrow(
      "assigned-site plan states no initial months",
    );
  });
});
