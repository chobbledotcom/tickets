import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const serviceCostLifecycle: ModelGuide = {
  badOutcome:
    "A repair costs 25 pence in August. A later reversal credits December instead. The August report still shows a cost.",
  cast: [
    {
      meaning:
        "Work such as a repair. It can reserve places on a listing, an item for hire.",
      term: "service event",
    },
    {
      meaning:
        "Where the cost belongs. Choose a listing or Other business cost for the event.",
      term: "account",
    },
    {
      meaning:
        "One entry in Money. A transfer out of the account adds to the cost. A transfer back reduces it.",
      term: "transfer",
    },
    {
      meaning:
        "The number of the latest transfer for this cost. A form remembers that number.",
      term: "revision",
    },
    {
      meaning:
        "A second request with a reference that already identifies a transfer.",
      term: "replay",
    },
  ],
  claim:
    "A correction belongs to the original account and date. An old form cannot replace a newer amount. A reversal is permanent.",
  limits: [
    "The examples cover two accounts and selected whole amounts. They do not cover every price or sequence of forms.",
    "The model supplies ordered transfers and new transfer numbers. It starts a replay after the reference lookup.",
    "Database tests must check reference lookup, concurrent writes and the absence of duplicate transfers. Money reports need separate date tests.",
    "The model checks decisions. It does not prove that a request will finish.",
  ],
  module: "ServiceCostLifecycle",
  safety:
    "The cost equals the sum of its transfers, never falls below zero and stays at zero after reversal.",
  steps: [
    {
      code: [
        {
          path: "src/shared/db/attendees/service-cost-rules.ts",
          symbol: "planServiceCost",
        },
        {
          path: "src/shared/db/attendees/service-cost-rules.ts",
          symbol: "serviceCostAccount",
        },
      ],
      rules: ["Init", "Signed"],
      title: "Record the repair in August",
      values: [
        { name: "original transfer", value: "7" },
        { name: "account", value: "cost:3" },
        { name: "date", value: "1 August 2026" },
        { name: "amount", value: "25 pence" },
      ],
      what: "The example charges listing 3. Another example puts the cost on service event 9 instead. The model compares each transfer with the requested amount, account and date.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/service-cost-rules.ts",
          symbol: "planServiceCostAdjustment",
        },
        {
          path: "src/shared/db/attendees/service-cost-rules.ts",
          symbol: "serviceCostBalance",
        },
      ],
      rules: ["MatchesCost", "CorrectTransfer", "Change"],
      title: "Correct the amount twice",
      values: [
        { name: "revision", value: "7, then 8, then 9" },
        { name: "sum of transfers", value: "25 + 15 − 15 = 25" },
      ],
      what: "Save amount adds 15 pence to reach 40. A second correction takes 15 pence back. Both transfers belong to listing 3 on 1 August. The amount returns to 25 but the revision changes twice.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/service-cost-machine-spec.ts",
          symbol: "serviceCostDecision",
        },
        {
          path: "src/shared/db/attendees/service-cost-machine-spec.ts",
          symbol: "SERVICE_COST_MACHINE",
        },
      ],
      rules: ["RequiredDecision", "SafeChange"],
      title: "Refuse an old form and keep a reversal final",
      values: [
        { name: "old form asks for 40", value: "stale" },
        { name: "after reversal", value: "0 pence, revision 10" },
      ],
      what: "A form from revision 7 cannot change the amount at revision 9. A repeat of 25 succeeds without a transfer. Reverse cost on a fresh form returns all 25 pence. The cost stays at zero even if a new form asks for 25.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/service-cost-rules.ts",
          symbol: "matchesStoredCostReplay",
        },
        {
          path: "src/shared/db/attendees/service-cost-rules.ts",
          symbol: "serviceCostReplayReceipt",
        },
      ],
      rules: ["Replay", "SafeReplay"],
      title: "Repeat the original request",
      values: [
        { name: "amount on the original request", value: "25 pence" },
        {
          name: "receipt after reversal",
          value: "Transfer 7, 1 August 2026, 0 pence",
        },
      ],
      what: "The same request returns the current amount, even if the event date changes. A different amount, event, destination or note fails the comparison. If the event no longer exists, the original transfer alone cannot supply a receipt.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/service-cost-legs.ts",
          symbol: "loadCostAmounts",
        },
        {
          path: "scripts/verify-models/service-cost.ts",
          symbol: "adjustmentFaults",
        },
      ],
      rules: ["TypeOK", "Next", "Safety"],
      title: "Check the total after each step",
      what: "The checker tests each start and each possible step from a safe state. It adds the signed transfer to a separate total. If a correction adds only 14 pence instead of 15, the totals disagree. A later step cannot hide that failure.",
    },
  ],
  title: "Correct a service event cost without a second charge",
};
/* jscpd:ignore-end */
