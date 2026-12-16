import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { TlaRecord } from "#scripts/verify-models/data.ts";
import { records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";

const model = registeredModel("ServiceCostLifecycle");
const world = "external:world";
const costs = [
  { account: "cost:3", costId: 7, date: "2026-08-01T00:00:00Z" },
  { account: "business_cost:9", costId: 17, date: "2026-12-31T23:59:59Z" },
];

const tables = (data: string) => ({
  changes: records(data, "CostChanges"),
  originals: records(data, "CostStarts"),
  replays: records(data, "CostReplays"),
});

const forCost = (costId: number) => (fact: TlaRecord) => fact.costId === costId;

describe("Service event cost model", () => {
  it("keeps the full original, increase, decrease and reversal on each account and date", async () => {
    const { changes, originals } = tables(await model.data());
    expect(originals).toEqual(
      costs.map((cost) => ({
        ...cost,
        destination: world,
        occurredAt: cost.date,
        requested: 25,
        source: cost.account,
        units: 25,
      })),
    );
    for (const { account, costId, date } of costs) {
      const posted = changes
        .filter(forCost(costId))
        .filter((row) => row.kind === "post");
      for (const [step, before, target, units] of [
        [0, 25, 40, 15],
        [1, 40, 25, 15],
        [2, 25, 0, 25],
        [0, 25, 1, 24],
        [0, 25, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 25],
      ] as const) {
        expect(posted).toContainEqual({
          after: target,
          afterRevision: costId + step + 1,
          before,
          costId,
          destination: target > before ? world : account,
          kind: "post",
          linked: true,
          occurredAt: date,
          revision: costId + step,
          seen: costId + step,
          source: target > before ? account : world,
          target,
          units,
        });
      }
    }
  });

  it("keeps stale, missing and future revisions, retries, and refused edits after reversal", async () => {
    const { changes } = tables(await model.data());
    for (const { costId } of costs) {
      const rows = changes.filter(forCost(costId));
      for (const [step, before, target, seen, kind] of [
        [0, 25, 40, 0, "stale"],
        [0, 25, 0, costId + 1, "stale"],
        [2, 25, 40, costId, "stale"],
        [2, 25, 0, costId, "stale"],
        [2, 25, 25, costId, "saved"],
        [2, 25, 25, costId + 2, "saved"],
        [3, 0, 25, costId + 3, "reversed"],
        [3, 0, 25, costId, "reversed"],
        [3, 0, 0, costId, "saved"],
      ] as const) {
        expect(rows).toContainEqual({
          after: before,
          afterRevision: costId + step,
          before,
          costId,
          destination: "",
          kind,
          linked: false,
          occurredAt: "",
          revision: costId + step,
          seen,
          source: "",
          target,
          units: 0,
        });
      }
    }
  });

  it("compares original identity fields separately and returns the live amount even after reversal", async () => {
    const { replays } = tables(await model.data());
    for (const { costId, date } of costs) {
      const rows = replays.filter(forCost(costId));
      for (const probe of ["amount", "memo", "event", "listing", "deleted"]) {
        expect(rows).toContainEqual({
          before: 25,
          costId,
          kind: "mismatch",
          probe,
          replyAmount: -1,
          replyDate: "",
          replyId: 0,
          revision: costId,
        });
      }
      for (const [step, before] of [
        [0, 25],
        [1, 40],
        [2, 25],
        [3, 0],
      ] as const) {
        for (const probe of ["same", "rescheduled"]) {
          expect(rows).toContainEqual({
            before,
            costId,
            kind: "replayed",
            probe,
            replyAmount: before,
            replyDate: date,
            replyId: costId,
            revision: costId + step,
          });
        }
      }
    }
  });

  it("changes only the intended business evidence in each control", async () => {
    const honest = tables(await model.data());
    const faults = await Promise.all(
      model.controls.map(async (control) => {
        const bad = tables(await control.data());
        const changed = (key: keyof typeof honest) =>
          bad[key].flatMap((row, index) => {
            const original = honest[key][index]!;
            const differences = Object.entries(row).filter(
              ([field, value]) => value !== original[field],
            );
            return differences.length === 0
              ? []
              : [{ costId: row.costId, ...Object.fromEntries(differences) }];
          });
        return [
          control.phase,
          ...changed("originals"),
          ...changed("changes"),
          ...changed("replays"),
        ];
      }),
    );
    expect(faults).toEqual([
      ["initial", { costId: 7, units: 24 }],
      ["step", { costId: 7, units: 14 }],
      ["step", { costId: 7, occurredAt: "2027-01-01T00:00:00Z" }],
      ["step", { costId: 17, destination: "cost:3" }],
      ["step", { afterRevision: 8, costId: 7 }],
      [
        "step",
        {
          after: 40,
          afterRevision: 10,
          costId: 7,
          destination: world,
          kind: "post",
          linked: true,
          occurredAt: costs[0]!.date,
          source: "cost:3",
          units: 15,
        },
      ],
      [
        "step",
        {
          after: 25,
          afterRevision: 11,
          costId: 7,
          destination: world,
          kind: "post",
          linked: true,
          occurredAt: costs[0]!.date,
          source: "cost:3",
          units: 25,
        },
      ],
      [
        "step",
        {
          costId: 7,
          kind: "replayed",
          replyAmount: 25,
          replyDate: costs[0]!.date,
          replyId: 7,
        },
      ],
      ["step", { costId: 17, replyAmount: 25 }],
    ]);
  });
});
