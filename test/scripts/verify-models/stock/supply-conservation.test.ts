import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { registeredModel } from "#test/scripts/verify-models/registered-model.ts";
import { records } from "#test-utils/tla-data.ts";

const { controls, data } = registeredModel("StockSupplyConservation");

type Fact = Record<string, string | boolean | number>;

describe("stock supply conservation checker data", () => {
  it("writes the module header, unit weight constant, and all eighteen scenario facts", async () => {
    const rendered = await data();
    expect(rendered).toContain("---- MODULE StockSupplyConservationData ----");
    expect(rendered).toContain("BULK_UNIT_WEIGHT_G == 100");
    expect(rendered).toContain("SupplyFactsCount == 18");
    const parsed = records(rendered, "SupplyFacts") as Fact[];
    expect(parsed).toHaveLength(18);

    // Scenario 1: shared pool + direct demand conserves physical capacity (1 + 1 = 2).
    expect(parsed[0]).toMatchObject({
      engineCanAssign: true,
      itemSupply: 1,
      physicalUsable: 2,
      poolDemanded: true,
      poolSupply: 1,
      shortage: 0,
    });
    // Scenario 3: saturated pool matches engine refusal.
    expect(parsed[2]).toMatchObject({
      engineCanAssign: false,
      shortage: 1,
      targetAllocated: 1,
      targetNeeded: 2,
      targetSupply: 1,
    });
    // Scenario 5: bulk shelf capacity subtracts checked-out units only.
    expect(parsed[4]).toMatchObject({
      bulkCheckedOutQty: 2,
      bulkStoredQty: 5,
      onHandQty: 3,
      onHandWeightG: 300,
    });
    // Scenario 6: undated active allocation alert stays visible.
    expect(parsed[5]).toMatchObject({
      alertCount: 1,
      dayAlertCount: 0,
      undatedAlertCount: 1,
      undatedBadHold: true,
    });
    // Scenario 7: refunded booking has zero tab requirements and zero unassigned
    // demand, while still holding its allocated item on the forecast with alert.
    expect(parsed[6]).toMatchObject({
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
    expect(parsed[7]).toMatchObject({
      engineCanAssign: false,
      forecastAllocated: 3,
      forecastNeeded: 3,
      tabAllocated: 3,
      tabRequired: 3,
    });
    // Scenario 9: early loan checked out Thursday for Saturday blocks Friday.
    expect(parsed[8]).toMatchObject({
      engineCanAssign: false,
      extraCustodyHeld: 1,
      poolSupply: 0,
      shortage: 1,
    });
    // Scenario 10: early loan counted once on its own booked Saturday.
    expect(parsed[9]).toMatchObject({
      engineCanAssign: false,
      extraCustodyHeld: 0,
      poolSupply: 1,
      shortage: 0,
      targetAllocated: 1,
    });
    // Scenario 11: overdue Tuesday loan blocks Thursday (today) with alert.
    expect(parsed[10]).toMatchObject({
      dayAlertCount: 1,
      engineCanAssign: false,
      extraCustodyHeld: 1,
      poolSupply: 0,
      shortage: 1,
    });
    // Scenario 12: overdue Tuesday loan does not rewrite past Wednesday.
    expect(parsed[11]).toMatchObject({
      engineCanAssign: true,
      extraCustodyHeld: 0,
      poolSupply: 1,
      shortage: 0,
    });
    // Scenarios 13-17: cross-order two-kit planner vs independent enumeration.
    expect(parsed[12]).toMatchObject({
      enumFeasible: true,
      planOutcome: "suggested",
      proposedCables: 5,
      proposedSpkA: 1,
      proposedSpkB: 1,
      provenShort: 0,
    });
    expect(parsed[13]).toMatchObject({
      enumFeasible: false,
      enumMinShort: 1,
      planOutcome: "short",
      provenShort: 1,
      shortage: 1,
    });
    expect(parsed[14]).toMatchObject({
      enumFeasible: true,
      planOutcome: "suggested",
      proposedCables: 2,
      proposedSpkA: 0,
      proposedSpkB: 1,
    });
    expect(parsed[15]).toMatchObject({
      enumFeasible: false,
      enumMinShort: 0,
      planOutcome: "incompatible",
      provenShort: 0,
    });
    expect(parsed[16]).toMatchObject({
      budgetLimited: true,
      enumFeasible: true,
      planOutcome: "not_verified",
      provenShort: 0,
    });
    // Scenario 18 (Slice E five-cable identity): 5 stored, 3 checked out through Friday,
    // 2 on hand in the bin, 1 reserved for Friday -> 1 free on Friday (engineCanAssign true).
    expect(parsed[17]).toMatchObject({
      bulkCheckedOutQty: 3,
      bulkStoredQty: 5,
      engineCanAssign: true,
      onHandQty: 2,
      onHandWeightG: 200,
      shortage: 0,
      targetAllocated: 4,
      targetNeeded: 4,
      targetSupply: 5,
    });
  });

  it("observes the approval batch for both orders and refuses incomplete or surplus plans", async () => {
    const approvals = (text: string) => records(text, "ApprovalFacts");
    const clean = approvals(await data());
    const outcomes = clean.map(
      ({ accepted, firstUnits, outcome, secondUnits }) => [
        accepted,
        outcome,
        firstUnits,
        secondUnits,
      ],
    );
    expect(outcomes).toEqual([
      [true, "accepted", 1, 1],
      [false, "invalid_plan", 0, 0],
      [false, "plan_changed", 0, 0],
      [false, "invalid_plan", 0, 0],
      [false, "invalid_plan", 0, 0],
    ]);
    const [partial, surplus, wrongRefusal] = controls.slice(-3);
    expect(approvals(await partial!.data())).toEqual(
      clean.with(1, {
        ...clean[1]!,
        accepted: true,
        firstUnits: 1,
        outcome: "accepted",
      }),
    );
    expect(approvals(await surplus!.data())).toEqual(
      clean.with(4, {
        ...clean[4]!,
        accepted: true,
        firstUnits: 2,
        outcome: "accepted",
        secondUnits: 1,
      }),
    );
    expect(approvals(await wrongRefusal!.data())).toEqual(
      clean.with(2, { ...clean[2]!, outcome: "invalid_plan" }),
    );
  });

  it("corrupts only the target regression scenario in each of the eight controls", async () => {
    const clean = records(await data(), "SupplyFacts") as Fact[];
    const expectedPatches: readonly [
      number,
      Record<string, number | string>,
    ][] = [
      [0, { poolSupply: 2 }],
      [4, { onHandQty: 5, onHandWeightG: 500 }],
      [5, { alertCount: 0, undatedAlertCount: 0 }],
      [7, { tabRequired: 1 }],
      [8, { poolSupply: 1, shortage: 0, targetSupply: 1 }],
      [12, { proposedCables: 4, proposedSpkA: 2, proposedSpkB: 0 }],
      [
        13,
        {
          planOutcome: "suggested",
          proposedCables: 4,
          proposedSpkA: 1,
          proposedSpkB: 1,
          provenShort: 0,
        },
      ],
      [
        14,
        {
          planOutcome: "short",
          proposedCables: 0,
          proposedSpkA: 0,
          proposedSpkB: 0,
          provenShort: 2,
        },
      ],
    ];
    expect(controls).toHaveLength(expectedPatches.length + 3);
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
