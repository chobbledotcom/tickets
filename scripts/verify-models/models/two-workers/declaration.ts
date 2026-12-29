import type { ModelDeclaration } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const stages = [
  ["ready", "ready"],
  ["active", "active"],
  ["replaced", "replaced"],
  ["done", "done"],
] as const;

export const twoWorkersDeclaration = {
  compiler: "finite",
  context: [
    "scripts/verify-models/models/two-workers/language.ts",
    "scripts/verify-models/models/two-workers/model.ts",
    "src/shared/db/payment-claim/take.ts",
    "src/shared/payment/claim.ts",
    "src/shared/payment/row-transitions.ts",
  ],
  controls: [
    [
      "a stale run releasing a replacement claim",
      "step",
      "corruptSettleData",
      [
        [
          { owner: "w1", w2: "replaced" },
          { owner: "none", w1: "active", w2: "done" },
        ],
        [
          { owner: "w2", w1: "replaced" },
          { owner: "none", w1: "done", w2: "active" },
        ],
      ],
    ],
    [
      "a run taking a live claim",
      "step",
      "earlyExpiryData",
      [
        [
          { expired: false, owner: "w1" },
          { owner: "w2", w1: "active", w2: "active" },
        ],
        [
          { expired: false, owner: "w2" },
          { owner: "w1", w1: "active", w2: "active" },
        ],
      ],
    ],
  ],
  data: "modelData",
  module: "TwoWorkers",
  trace: {
    expired: [
      "Lease",
      [
        [false, "current"],
        [true, "expired"],
      ],
    ],
    owner: [
      "Owner",
      [
        ["none", "nobody"],
        ["w1", "the first run"],
        ["w2", "the second run"],
      ],
    ],
    staleRelease: [
      "Stale release mark",
      [
        [false, "off"],
        [true, "on"],
      ],
    ],
    w1: ["First run", stages],
    w2: ["Second run", stages],
  },
} as const satisfies ModelDeclaration<
  "modelData" | "corruptSettleData" | "earlyExpiryData"
>;
/* jscpd:ignore-end */
