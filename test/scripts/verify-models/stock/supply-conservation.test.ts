import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { observeScenario } from "#scripts/verify-models/stock/supply-observe.ts";
import { SUPPLY_SCENARIOS } from "#scripts/verify-models/stock/supply-scenarios.ts";
import { firstOf } from "#shared/required-value.ts";
import { registeredModel } from "#test/scripts/verify-models/registered-model.ts";
import { records } from "#test-utils/tla-data.ts";

const { controls, data } = registeredModel("StockSupplyConservation");

type Fact = Record<string, string | boolean | number>;

describe("stock supply conservation checker data", () => {
  it("refuses to certify a plan when its scenario has no booking group", () => {
    const [sample] = firstOf(SUPPLY_SCENARIOS, "Expected a supply scenario");
    const empty = {
      ...sample,
      allocations: [],
      bookings: [],
      checkPlan: true,
      name: "empty_orders",
    };
    expect(() => observeScenario(empty)).toThrow(
      "Expected one group in empty_orders",
    );
  });

  it("observes physical inventory, recorded claims and feasible kits", async () => {
    const rendered = await data();
    expect(rendered).toContain("---- MODULE StockSupplyConservationData ----");
    expect(rendered).toContain("BULK_UNIT_WEIGHT_G == 100");
    expect(rendered).toContain("SupplyFactsCount == 26");
    const parsed = records(rendered, "SupplyFacts") as Fact[];
    expect(parsed).toHaveLength(26);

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
    // A refund leaves the physical claim and alert, not an order credit.
    expect(parsed[6]).toMatchObject({
      alertCount: 1,
      dayAlertCount: 1,
      forecastAllocated: 0,
      forecastNeeded: 0,
      forecastUnassigned: 0,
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
      enumFirst: "1:2:1,1:3:3,2:1:1,2:3:2",
      planOutcome: "suggested",
      proposal: "1:2:1,1:3:3,2:1:1,2:3:2",
      proposedCables: 5,
      proposedSpkA: 1,
      proposedSpkB: 1,
      provenShort: 0,
    });
    expect(parsed[13]).toMatchObject({
      enumFeasible: false,
      enumMinShort: 1,
      planOutcome: "short",
      provenResource: "2026-06-13:item:3",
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
      proposal: "",
      provenResource: "",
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

  it("subtracts holds through their last day without a checkout or credit", async () => {
    const rows = records(await data(), "SupplyFacts");
    expect(
      rows
        .slice(18, 21)
        .map((row) => [
          row.scenario,
          row.bulkHeld,
          row.targetSupply,
          row.shortage,
          row.onHandQty,
          row.forecastAllocated,
          row.tabAllocated,
        ]),
    ).toEqual([
      ["held_cables_2026-06-13", 3, 2, 1, 5, 0, 0],
      ["held_cables_2026-06-14", 2, 3, 0, 5, 0, 0],
      ["held_cables_2026-06-15", 0, 5, 0, 5, 0, 0],
    ]);
    expect(
      rows
        .slice(21, 23)
        .map((row) => [
          row.heldPool,
          row.poolSupply,
          row.engineCanAssign,
          row.shortage,
        ]),
    ).toEqual([
      [1, 0, false, 1],
      [0, 1, true, 0],
    ]);
  });

  it("keeps fixed roots separate and checks every day of a proposal", async () => {
    const rows = records(await data(), "SupplyFacts");
    expect(rows[23]).toMatchObject({
      enumFeasible: false,
      enumMinShort: 1,
      enumResource: "2026-06-13:item:2",
      forecastAllocated: 1,
      planOutcome: "short",
      provenResource: "2026-06-13:item:2",
      provenShort: 1,
      scenario: "fixed_b_is_not_an_accessory",
    });
    expect(rows[24]).toMatchObject({
      bulkHeld: 2,
      enumFirst: "1:2:1,1:3:2",
      enumSecond: "",
      planOutcome: "suggested",
      proposal: "1:2:1,1:3:2",
      targetSupply: 3,
    });
    expect(rows[25]).toMatchObject({
      enumFirst: "1:1:1",
      enumSecond: "1:2:1",
      planOutcome: "suggested",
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
      [true, "accepted", 1, 1],
      [true, "accepted", 1, 1],
      [false, "plan_changed", 0, 0],
      [false, "plan_changed", 0, 0],
      [false, "plan_changed", 0, 0],
      [false, "plan_changed", 0, 0],
    ]);
    const [partial, surplus, wrongRefusal, held, note] = controls.slice(-5);
    expect(approvals(await partial!.data())).toEqual(
      clean.with(1, {
        ...clean[1]!,
        accepted: true,
        firstUnits: 1,
        outcome: "accepted",
        picksPreserved: true,
      }),
    );
    expect(approvals(await surplus!.data())).toEqual(
      clean.with(4, {
        ...clean[4]!,
        accepted: true,
        firstUnits: 2,
        outcome: "accepted",
        picksPreserved: true,
        secondUnits: 1,
      }),
    );
    expect(approvals(await wrongRefusal!.data())).toEqual(
      clean.with(2, { ...clean[2]!, outcome: "invalid_plan" }),
    );
    expect(approvals(await held!.data())).toEqual(
      clean.with(7, {
        ...clean[7]!,
        accepted: true,
        firstUnits: 1,
        outcome: "accepted",
        picksPreserved: true,
        secondUnits: 1,
      }),
    );
    expect(approvals(await note!.data())).toEqual(
      clean.with(5, {
        ...clean[5]!,
        accepted: false,
        firstUnits: 0,
        outcome: "plan_changed",
        picksPreserved: false,
        secondUnits: 0,
      }),
    );
  });

  it("corrupts only the target scenario in each supply control", async () => {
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
      [
        12,
        {
          proposal: "1:1:1,1:3:2,2:1:1,2:3:2",
          proposedCables: 4,
          proposedSpkA: 2,
          proposedSpkB: 0,
        },
      ],
      [
        13,
        {
          planOutcome: "suggested",
          proposal: "1:2:1,1:3:2,2:1:1,2:3:2",
          proposedCables: 4,
          proposedSpkA: 1,
          proposedSpkB: 1,
          provenResource: "",
          provenShort: 0,
        },
      ],
      [
        14,
        {
          planOutcome: "short",
          proposal: "",
          proposedCables: 0,
          proposedSpkA: 0,
          proposedSpkB: 0,
          provenResource: "2026-06-13:item:3",
          provenShort: 2,
        },
      ],
      [12, { proposal: "1:1:1,1:3:2,2:2:1,2:3:3" }],
      [
        23,
        {
          planOutcome: "suggested",
          proposal: "1:1:1",
          proposedSpkA: 1,
          provenResource: "",
          provenShort: 0,
        },
      ],
      [18, { shortage: 0, targetSupply: 3 }],
      [13, { provenResource: "2026-06-13:item:2" }],
      [16, { provenResource: "2026-06-13:item:3", provenShort: 2 }],
    ];
    expect(controls).toHaveLength(expectedPatches.length + 5);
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
