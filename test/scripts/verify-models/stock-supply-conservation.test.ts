import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  BULK_UNIT_WEIGHT_G,
  SUPPLY_FACTS,
} from "#scripts/verify-models/stock-supply-conservation.ts";
import { records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";

const { controls, data } = registeredModel("StockSupplyConservation");

type Fact = Record<string, string | boolean | number>;

describe("stock supply conservation checker data", () => {
  it("writes the module header, unit weight constant, and all eight scenario facts", async () => {
    const rendered = await data();
    expect(rendered).toContain("---- MODULE StockSupplyConservationData ----");
    expect(rendered).toContain(`BULK_UNIT_WEIGHT_G == ${BULK_UNIT_WEIGHT_G}`);
    expect(rendered).toContain("SupplyScenarioCount == 8");
    const parsed = records(rendered, "SupplyFacts") as Fact[];
    expect(parsed).toHaveLength(8);
    expect(SUPPLY_FACTS).toHaveLength(8);

    // Scenario 1: shared pool + direct demand conserves physical capacity (1 + 1 = 2).
    expect(SUPPLY_FACTS[0]).toMatchObject({
      engineCanAssign: true,
      itemSupply: 1,
      physicalUsable: 2,
      poolDemanded: true,
      poolSupply: 1,
      shortage: 0,
    });
    // Scenario 3: saturated pool matches engine refusal.
    expect(SUPPLY_FACTS[2]).toMatchObject({
      engineCanAssign: false,
      shortage: 1,
      targetAllocated: 1,
      targetNeeded: 2,
      targetSupply: 1,
    });
    // Scenario 5: bulk shelf capacity subtracts checked-out units only.
    expect(SUPPLY_FACTS[4]).toMatchObject({
      bulkCheckedOutQty: 2,
      bulkStoredQty: 5,
      onHandQty: 3,
      onHandWeightG: 300,
    });
    // Scenario 6: undated active allocation alert stays visible.
    expect(SUPPLY_FACTS[5]).toMatchObject({
      alertCount: 1,
      dayAlertCount: 0,
      undatedAlertCount: 1,
      undatedBadHold: true,
    });
    // Scenario 7: refunded booking has zero tab requirements and zero unassigned
    // demand, while still holding its allocated item on the forecast with alert.
    expect(SUPPLY_FACTS[6]).toMatchObject({
      alertCount: 1,
      dayAlertCount: 1,
      forecastAllocated: 1,
      forecastNeeded: 1,
      forecastUnassigned: 0,
      hasExtraHold: true,
      tabAllocated: 0,
      tabRequired: 0,
      tabUnassigned: 0,
    });
    // Scenario 8: kit accessory demand matches across forecast and Attendee Stock tab.
    expect(SUPPLY_FACTS[7]).toMatchObject({
      engineCanAssign: false,
      forecastAllocated: 3,
      forecastNeeded: 3,
      tabAllocated: 3,
      tabRequired: 3,
    });
  });

  it("corrupts only the target regression scenario in each of the four controls", async () => {
    const clean = records(await data(), "SupplyFacts") as Fact[];
    const expectedPatches: readonly [number, Record<string, number>][] = [
      [0, { poolSupply: 2 }],
      [4, { onHandQty: 5, onHandWeightG: 500 }],
      [5, { alertCount: 0, undatedAlertCount: 0 }],
      [7, { tabRequired: 1 }],
    ];
    expect(controls).toHaveLength(expectedPatches.length);
    for (const [
      controlIndex,
      [factIndex, patch],
    ] of expectedPatches.entries()) {
      const corrupted = records(
        await controls[controlIndex]!.data(),
        "SupplyFacts",
      ) as Fact[];
      const target = clean[factIndex]!;
      expect(corrupted).toEqual(clean.with(factIndex, { ...target, ...patch }));
    }
  });
});
