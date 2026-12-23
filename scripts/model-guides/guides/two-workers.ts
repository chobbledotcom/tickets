import type { GuideStory } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const twoWorkers: GuideStory = {
  badOutcome:
    "An old refund run clears a replacement claim or settles after the replacement finishes.",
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
    {
      meaning:
        "A record that the model keeps if a displaced run settles the row. The database does not store this field.",
      term: "staleRelease",
    },
  ],
  claim:
    "The stored claim must agree with the active refund run, even if the first run pauses and returns after takeover.",
  limits: [
    "Two slots represent distinct runs for attendee 7. Only a completed slot can start afresh. A displaced run can still return with its old claim.",
    "The two slots use distinct sample command ids and write times. A new run in a completed slot reuses its sample. The model does not test how the app generates ids.",
    "The model tests the claim decisions. It assumes atomic writes. It does not establish SQL isolation, a lease duration, eventual progress or a single provider payout.",
  ],
  module: "TwoWorkers",
  steps: [
    {
      code: [
        {
          detail: "declaration",
          path: "scripts/verify-models/two-workers.ts",
          symbol: "refundMachine",
        },
      ],
      rules: [
        "Domain: Two runs and one payment row",
        "Initially: Before either run takes the row",
        "Init",
      ],
      title: "Start before either run takes the row",
      what: "Read the TypeScript declaration below. The state of each run records its history. Only the owner field represents the stored claim.",
    },
    {
      code: [
        { path: "src/shared/payment/claim.ts", symbol: "decideClaim" },
        { path: "src/shared/payment/row-transitions.ts", symbol: "grantClaim" },
      ],
      rules: [
        "Action: Take",
        "Action: Expire",
        "Fault: a run taking a live claim",
        "Next",
      ],
      title: "Let the second run try before and after expiry",
      what: "The claim decision sees a cutoff at the write time or after it. A live claim refuses takeover. A successful takeover replaces the old run but does not stop it.",
    },
    {
      code: [
        {
          path: "src/shared/payment/row-transitions.ts",
          symbol: "settledRowState",
        },
      ],
      rules: [
        "Action: Settle",
        "Invariant: Only the active run owns the row",
        "Fault: a stale run releasing a replacement claim",
        "Safety",
      ],
      title: "Let the old run return",
      what: "A refusal changes nothing, even after the new run finishes. An empty row alone cannot show who settled it. The model records any success by a displaced run. The controls borrow the new run's identity or permit an early takeover.",
    },
    {
      code: [
        {
          detail: "declaration",
          path: "scripts/verify-models/finite.ts",
          symbol: "finiteData",
        },
      ],
      rules: ["Action: Restart"],
      title: "Reuse a completed slot",
      what: "The second run can finish and leave the row empty. Restart changes its slot from done to ready. It can now take the row again. The first run is still replaced and cannot restart.",
    },
  ],
  title: "A paused refund run cannot release a new claim",
};
/* jscpd:ignore-end */
