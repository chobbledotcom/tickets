// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeCommandEvidence } from "#test/scripts/verify-models/stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const first = { action: "claim", beforeOwner: "", capacity: 2, name: "Ada" };
const stillHeld = { afterCount: 1, afterHeld: 2, afterOwner: "Ben" };
const controls = [
  [
    { action: "claim", beforeOwner: "Ada", capacity: 2, name: "Ben" },
    { afterCount: 2, afterHeld: 4, afterOwner: "Ada,Ben", outcome: "written" },
  ],
  [first, { afterHeld: 1 }],
  [first, { afterQuantity: 0 }],
  [
    { action: "release", capacity: 2 },
    { ...stillHeld, afterOwner: "Ada", outcome: "stale" },
  ],
  [
    { action: "lastDay", capacity: 2 },
    { afterCount: 0, afterHeld: 0, afterOwner: "", outcome: "expired" },
  ],
  [
    { action: "expire", capacity: 2 },
    { ...stillHeld, outcome: "open" },
  ],
  [first, { beforeHeld: -1 }],
] as const;
const sizes = [2, 1, 1_000_000];
const steps = [
  ["claim", "Ada", "", "Ada", "written"],
  ["claim", "Ben", "Ada", "Ada", "hold_unavailable"],
  ["release", "Ada", "Ada", "", "written"],
  ["claim", "Ben", "", "Ben", "written"],
  ["lastDay", "Ben", "Ben", "Ben", "open"],
  ["claim", "Ada", "Ben", "Ben", "hold_unavailable"],
  ["expire", "Ben", "Ben", "", "expired"],
  ["claim", "Cara", "", "Cara", "written"],
] as const;
/* jscpd:ignore-end */

const expected = [
  ...sizes.flatMap((size) => steps.map((step) => [size, ...step])),
  [5, "claim", "Ada", "", "Ada", "written"],
  [5, "claim", "Ben", "Ada", "Ada,Ben", "written"],
  [5, "claim", "Cara", "Ada,Ben", "Ada,Ben", "hold_unavailable"],
  [5, "release", "Ada", "Ada,Ben", "Ben", "written"],
  [5, "lastDay", "Ben", "Ben", "Ben", "open"],
  [5, "expire", "Ben", "Ben", "", "expired"],
  [0, "claim", "Ada", "", "", "hold_unavailable"],
];

describeCommandEvidence(
  "whole and partial holds",
  "StockSupplyConservation",
  {
    caseOf: (fact) =>
      [
        fact.capacity,
        fact.action,
        fact.name,
        fact.beforeOwner,
        fact.afterOwner,
        fact.outcome,
      ].join(":"),
    controls,
    outcomes: { expired: 4, hold_unavailable: 8, open: 4, written: 15 },
    wanted: expected.map((step) => step.join(":")),
  },
  (clean) => {
    it("keeps each unit on hand through each hold, refusal, release and expiry", () => {
      for (const fact of clean()) {
        for (const side of ["before", "after"]) {
          const owner = fact[`${side}Owner`];
          const count = owner === "" ? 0 : String(owner).split(",").length;
          const held =
            fact.capacity === 5
              ? { "": 0, Ada: 2, "Ada,Ben": 3, Ben: 1 }[String(owner)]
              : count * Number(fact.capacity);
          expect([
            fact[`${side}Quantity`],
            fact[`${side}Status`],
            fact[`${side}Revision`],
            fact[`${side}Count`],
            fact[`${side}Held`],
            fact.eligible,
          ]).toEqual([
            fact.capacity,
            "available",
            1,
            count,
            held,
            Number(fact.beforeHeld) < Number(fact.capacity),
          ]);
        }
      }
    });
  },
);
