import type { GuideStory } from "#scripts/model-guides/types.ts";

const RULES = "scripts/verify-models/models/subscription-lifecycle/rules.ts";

/** The everyday story of one subscription row across the scheduled check and
 * the owner cancel. */
/* jscpd:ignore-start -- static data, not code */
export const subscriptionLifecycle: GuideStory = {
  badOutcome:
    "An ended row holds a paid renewal out of the ledger, or a refused read removes money that the row already holds.",
  cast: [
    {
      meaning:
        "One stored row that links an attendee to a listing and holds the subscription status word.",
      term: "booking row",
    },
    {
      meaning: "The status word in the booking row. It is a database column.",
      term: "booking status",
    },
    {
      meaning:
        "The status word that Stripe holds. It is model state, not a database column.",
      term: "Stripe status",
    },
    {
      meaning:
        "One later payment of the plan. The model stops at one renewal for each row.",
      term: "renewal",
    },
    {
      meaning:
        "The transfer rows that record money for the row. The model counts the renewal legs.",
      term: "ledger",
    },
    {
      meaning:
        "One prepared command result. The producer runs the real command before it supplies the values.",
      term: "move",
    },
    {
      meaning:
        "The two status groups. Live has active, incomplete, past due, paused, on trial, and unpaid. End has cancelled and incomplete expired.",
      term: "live and end statuses",
    },
  ],
  claim:
    "This page follows one booking row through the scheduled check and the owner cancel. A row becomes ended only when Stripe ends and every paid renewal sits in the ledger. The ledger never holds a renewal that Stripe does not hold as paid.",
  limits: [
    "Separate SQL tests check a status write from an old snapshot, batch atomicity and the real scheduler.",
    "Direct tests check all 1,152 moves. Of these, 264 start with an ended row that differs from Stripe in status or paid renewals. Safety excludes those states.",
  ],
  module: "SubscriptionLifecycle",
  steps: [
    {
      code: [
        {
          path: "src/features/subscriptions/plan.ts",
          symbol: "planOfStart",
        },
        {
          path: "scripts/verify-models/models/subscription-lifecycle/facts.ts",
          symbol: "lifecycleCases",
        },
        { detail: "declaration", path: RULES, symbol: "subscriptionRules" },
        { detail: "declaration", path: RULES, symbol: "requiredInputs" },
        { detail: "declaration", path: RULES, symbol: "coverage" },
      ],
      rules: [
        "Domain: One subscription",
        "Initially: First checkout",
        "Fault: missing lifecycle move",
        "Fault: duplicate lifecycle move",
        "Init",
      ],
      title: "Start at the first checkout",
      values: [
        { name: "booking status", value: "active" },
        { name: "Stripe status", value: "active" },
        { name: "paid", value: "0" },
        { name: "recorded", value: "0" },
        {
          name: "example domain",
          value:
            "2 commands, 3 Stripe replies, 8 booking statuses, 8 Stripe statuses, and 3 ledger pairs. That makes 1,152 moves.",
        },
      ],
      what: "At checkout the row holds the status that Stripe reported. The plan has no renewal yet. The checker compares each move with the expected inputs at that position. The inputs cover every combination of command, reply, booking status, Stripe status and renewal counts. The allowed pairs of paid and recorded counts are (0, 0), (1, 0) and (1, 1). A duplicate cannot replace a missing move.",
    },
    {
      code: [
        {
          detail: "declaration",
          path: "src/features/subscriptions/plan.ts",
          symbol: "SUBSCRIPTION_NODE_OF",
        },
        { detail: "declaration", path: RULES, symbol: "providerStep" },
      ],
      rules: ["Action: Stripe changes the subscription", "Next"],
      title: "Stripe moves on its own",
      values: [
        { name: "Stripe status", value: "active, then cancelled" },
        { name: "paid", value: "0, then 1" },
        { name: "booking status", value: "active, unchanged" },
        { name: "recorded", value: "0, unchanged" },
      ],
      what: "Stripe can change a live subscription to any status and can take one renewal payment. This step is an assumption about Stripe. The booking row does not change. A subscription that Stripe ends stays live in the row until a command records the end. An ended Stripe subscription does not change and takes no payment.",
    },
    {
      code: [
        {
          path: "src/features/subscriptions/record.ts",
          symbol: "recordStripeReport",
        },
        {
          path: "scripts/verify-models/models/subscription-lifecycle/facts.ts",
          symbol: "lifecycleScenario",
        },
        { detail: "declaration", path: RULES, symbol: "commandStep" },
      ],
      rules: ["Action: The scheduled check or the owner cancels"],
      title: "Choose a move for the current row",
      values: [
        {
          name: "state",
          value:
            "active booking status, active Stripe status, 0 paid, 0 recorded",
        },
        { name: "command", value: "scheduled check" },
      ],
      what: "Each move needs the current row status, Stripe status, paid count and ledger count. The checker can choose any command and reply with those four inputs. The observed result supplies the next state. Direct tests check the start of each move and repeat both command orders on a real row.",
    },
    {
      code: [
        {
          path: "src/features/subscriptions/status-check.ts",
          symbol: "runSubscriptionCheck",
        },
        {
          path: "src/features/subscriptions/record.ts",
          symbol: "recordObserved",
        },
        { detail: "declaration", path: RULES, symbol: "commandLaw" },
      ],
      rules: [
        "Action: The scheduled check or the owner cancels",
        "Fault: end before the last renewal",
        "Fault: local end before the Stripe end",
      ],
      title: "The check records the last renewal with the end",
      values: [
        { name: "command", value: "scheduled check" },
        { name: "reply", value: "full reply" },
        { name: "booking status", value: "active, then cancelled" },
        { name: "Stripe status", value: "cancelled" },
        { name: "paid", value: "1" },
        { name: "recorded", value: "0, then 1" },
        { name: "outcome", value: "normal return" },
      ],
      what: "Stripe ends the subscription after one more paid renewal. The row still says active and holds no renewal. The scheduled check reads the Stripe status and the paid invoices. The write records the renewal and the ended status in one batch. The row can become ended only in a write that also records the renewal.",
    },
    {
      code: [
        {
          path: "src/features/subscriptions/cancellation.ts",
          symbol: "cancelOwnerSubscription",
        },
        {
          path: "scripts/verify-models/models/subscription-lifecycle/run.ts",
          symbol: "lifecycleMoves",
        },
      ],
      rules: [
        "Action: The scheduled check or the owner cancels",
        "Fault: cancelled answer without an end",
        "Fault: invoice refusal changed the row",
      ],
      title: "The owner requests cancellation",
      values: [
        { name: "command", value: "owner cancellation" },
        { name: "booking status", value: "active" },
        { name: "Stripe status", value: "active, then cancelled" },
        { name: "outcome", value: "cancelled" },
        {
          name: "behind case",
          value: "invoice refusal. The row stays active.",
        },
      ],
      what: "The owner cancels one subscription. The production call cancels at Stripe, then records the status and the final paid invoices. A successful write returns cancelled and the row ends. A refused invoice read returns behind. Stripe ended the subscription but the row stays live, so a later check can still record its money. An ended row returns ended and sends no request.",
    },
    {
      code: [
        {
          path: "src/features/subscriptions/db.ts",
          symbol: "statusWrite",
        },
        {
          path: "src/features/subscriptions/db.ts",
          symbol: "renewalBookingGuard",
        },
        {
          path: "src/features/subscriptions/db.ts",
          symbol: "getCheckedRows",
        },
      ],
      rules: [
        "Invariant: Never invent money",
        "Invariant: Never lose a final payment",
        "Fault: renewal recorded twice",
        "Fault: ended row opened again",
      ],
      title: "An ended row holds all its money",
      values: [
        { name: "booking status", value: "cancelled" },
        { name: "Stripe status", value: "cancelled" },
        { name: "paid", value: "1" },
        { name: "recorded", value: "1" },
        { name: "refused read", value: "No stored value changes." },
      ],
      what: "The ledger never holds more renewals than Stripe. An ended row needs the same end status as Stripe and every paid renewal in the ledger. A refused read changes no stored value. A successful check records all paid renewals even if the status stays live. An ended row sends no requests. The scheduled check reads live rows only.",
    },
    {
      code: [
        { detail: "declaration", path: RULES, symbol: "subscriptionSafety" },
        {
          path: "scripts/verify-models/models/subscription-lifecycle/model.ts",
          symbol: "modelData",
        },
      ],
      rules: ["Invariant: Keep every failure", "Safety"],
      title: "A later success cannot hide an earlier failure",
      values: [
        { name: "checks", value: "pass" },
        { name: "Next", value: "A Stripe change, one command, or no change." },
      ],
      what: "Safety joins the type bounds, the ledger law, and the memory of every broken move law. A later good move cannot hide an earlier bad result. Next permits a Stripe change, one command, or no change. The model does not require a check to run.",
    },
  ],
  title: "The scheduled check and the owner cancel keep one paid renewal",
};
/* jscpd:ignore-end */
