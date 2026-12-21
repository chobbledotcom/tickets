import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const twoWorkers: ModelGuide = {
  badOutcome: "An old refund run returns and clears a replacement claim.",
  cast: [
    {
      meaning:
        "The command id, write time and phase that identify the run on the payment row.",
      term: "claim",
    },
    {
      meaning:
        "A run that took the row and has not yet released it or lost it to a replacement.",
      term: "active",
    },
    {
      meaning: "A run that can still return with an old claim.",
      term: "replaced",
    },
  ],
  claim:
    "The stored claim must agree with the active refund run, even if the first run pauses and returns after takeover.",
  limits: [
    "Two slots represent distinct runs for attendee 7. Only a completed slot can start afresh. A displaced run can still return with its old claim.",
    "The model assumes distinct command ids. It uses an expiry event, not a lease duration.",
    "The model tests the claim decisions. It assumes atomic writes. It does not establish SQL isolation, a lease duration, eventual progress or a single provider payout.",
  ],
  module: "TwoWorkers",
  safety: "Only the active run owns the row. No owner means no active run.",
  steps: [
    {
      code: [
        {
          detail: "declaration",
          path: "scripts/verify-models/two-workers.ts",
          symbol: "refundMachine",
        },
      ],
      rules: ["Init"],
      title: "Start before either run takes the row",
      what: "Read the TypeScript declaration below. The state of each run records its history. Only the owner field represents the stored claim.",
    },
    {
      code: [
        { path: "src/shared/payment/claim.ts", symbol: "decideClaim" },
        { path: "src/shared/payment/row-transitions.ts", symbol: "grantClaim" },
      ],
      rules: ["Next"],
      title: "Let the second run try before and after expiry",
      what: "The claim decision sees a cutoff at the write time or after it. A live claim refuses takeover. A successful takeover replaces the old run but does not stop it.",
    },
    {
      code: [
        {
          path: "src/shared/payment/row-transitions.ts",
          symbol: "settledRowState",
        },
        {
          detail: "declaration",
          path: "scripts/verify-models/finite.ts",
          symbol: "finiteData",
        },
      ],
      rules: ["Safety"],
      title: "Let the old run return",
      what: "A refusal keeps the claim. If the old run borrows the replacement's identity, the row clears while the new run stays active. The checker must reject that fault and a premature takeover.",
    },
  ],
  title: "A paused refund run cannot release a new claim",
};
/* jscpd:ignore-end */
