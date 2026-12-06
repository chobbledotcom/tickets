import type { ModelGuide } from "#scripts/model-guides/types.ts";

/** A payable Square link must keep its cancel handle. */
/* jscpd:ignore-start -- static data, not code */
export const squareLinkEnd: ModelGuide = {
  badOutcome:
    "A 200 reply with no cancelled order id deletes the only handle, and the Square link stays payable.",
  cast: [
    {
      meaning:
        "One attempt to pay for a reservation. Its payment link opens at Square.",
      term: "checkout",
    },
    {
      meaning:
        "The local row with the data needed to end the link. The stored labels are pending and ending.",
      term: "handle",
    },
    {
      meaning:
        "A background task and the temporary right that it holds on one row.",
      term: "claim",
    },
    {
      meaning: "Square's answer to one delete request.",
      term: "reply",
    },
    {
      meaning:
        "A separate provider message about a payment. It can arrive late.",
      term: "webhook",
    },
    {
      meaning: "A named time interval in the model, not a real timestamp.",
      term: "age",
    },
  ],
  claim:
    "A payable Square link keeps its cancel handle. A report of payment can remove the handle, but the local callback still needs the answers.",
  limits: [
    "Ages are names for intervals. The model does not read a real clock.",
    "Native lifetime, the retry margin, and provider evidence are assumptions.",
    "The handle age facts rebuild the cutoffs. The answer samples execute the expiry task and prune SQL.",
    "The reply examples cover eight shapes, not every possible message.",
    "SQL races, requests still in flight, and eventual completion need separate tests.",
  ],
  module: "SquareLinkEnd",
  safety:
    "A payable link with no end evidence keeps its handle. A deleted handle never returns. Cleanup keeps answers while a callback for a paid link can still arrive, and removes them after.",
  steps: [
    {
      code: [
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "LINK_END_NODES",
        },
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "SquareLinkEndStateSchema",
        },
      ],
      rules: ["Init", "TypeOK", "CheckoutHistoryConsistent"],
      title: "Start with no handle",
      values: [
        { name: "handleState", value: "unwritten" },
        { name: "sampledAge", value: "zero" },
        { name: "checkoutCreated", value: "FALSE" },
        { name: "linkEndEstablished", value: "FALSE" },
        { name: "handleRemovalSeen", value: "FALSE" },
      ],
      what: "Before checkout creation there is no stored row. The age starts at zero, which is below native expiry. The history flags start TRUE. TypeOK checks these shapes and ties row existence to checkoutCreated.",
    },
    {
      code: [
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "squareLinkEndMoveTo",
        },
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "LINK_END_MOVES",
        },
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "LINK_END_CHECKABLE_NODES",
        },
      ],
      rules: [
        "LocalStep",
        "LocalEvents",
        "CreationDoesNotRecreate",
        "RepresentativeCoverage",
        "AttemptCoverage",
        "EventCoverage",
        "InputFacts",
        "Next",
      ],
      title: "A checkout creates a pending handle",
      values: [
        { name: "checkout_created", value: "unwritten changes to pending" },
        { name: "claim_due", value: "pending changes to ending" },
        { name: "payment_completed", value: "pending changes to gone" },
        {
          name: "second creation",
          value: "A gone row refuses checkout_created.",
        },
      ],
      what: "Checkout creation writes the initial handle. A due task claims it and takes a lease, so the row shows ending. A payment completion can remove a pending handle, but no later creation can recreate a deleted one. Coverage rules require a representative and an attempt for each prepared pair.",
    },
    {
      code: [
        {
          detail: "declaration",
          path: "src/shared/square/link-end.ts",
          symbol: "squareLinkEndEventOf",
        },
        {
          path: "src/shared/square/link-end.ts",
          symbol: "endSquareLink",
        },
      ],
      rules: [
        "ReplyStep",
        "ApplyAttempt",
        "ReplyAgrees",
        "SafeAttempt",
        "ConclusiveEvidence",
        "RetryEvents",
        "RetryReturnsToQueue",
      ],
      title: "Square's answer picks the event",
      values: [
        {
          name: "200 with cancelled_order_id",
          value: "delete_answered_cancelled. ending changes to gone.",
        },
        {
          name: "200 with id only",
          value: "delete_inconclusive. ending changes to pending.",
        },
        {
          name: "409 with PAID",
          value: "delete_refused_paid. ending changes to gone.",
        },
        {
          name: "404",
          value: "delete_answered_missing. ending changes to gone.",
        },
      ],
      what: "The classifier maps the HTTP result to one event. A reply that proves nothing returns the row to pending. A paid refusal also ends the row because completion belongs to the payment path. ReplyStep applies the attempt and records whether the classifier agrees with the independently labelled reply.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/square.ts",
          symbol: "squareModelData",
        },
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "LINK_END_NODES",
        },
      ],
      rules: [
        "Age",
        "AgeMatches",
        "MayPay",
        "Prunable",
        "RequiredMargin",
        "AgeStartIsFresh",
        "AgeSamplesCoverStates",
        "TimePreservesPassedBoundaries",
        "AgeData",
      ],
      title: "Time crosses two limits",
      values: [
        { name: "native lifetime", value: "180 days" },
        { name: "retention and margin", value: "183 days" },
        {
          name: "native_before",
          value: "180 days minus 1 ms. mayPay TRUE.",
        },
        { name: "native_at", value: "180 days. mayPay FALSE." },
        { name: "retention_at", value: "183 days. Not prunable." },
        {
          name: "retention_after",
          value: "183 days plus 1 ms. Prunable and margin elapsed.",
        },
      ],
      what: "The producer places samples just before, at, and after each cutoff. Native expiry stops possible payment. The retention cutoff permits cleanup. The model requires the margin to be after native expiry. The supplied age moves never go backwards, and a passed boundary never reverses. Every age name has one fact.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/square.ts",
          symbol: "squareModelData",
        },
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "LINK_END_CHECKABLE_NODES",
        },
      ],
      rules: ["Prune", "Prunable", "RequiredMargin"],
      title: "Cleanup needs age past retention",
      values: [
        {
          name: "retention_at",
          value: "183 days exactly. Prunable FALSE. No delete.",
        },
        {
          name: "retention_after",
          value: "183 days plus 1 ms. Prunable TRUE. handleState becomes gone.",
        },
      ],
      what: "Prune deletes a stored handle only when the age is prunable. The rule does not ask for end evidence, because Safety catches an unsafe cutoff by a separate margin check. Cleanup cannot delete at the exact cutoff, since the comparison is strict.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/square.ts",
          symbol: "corruptSquareData",
        },
        {
          path: "src/shared/payment/square-link-end-machine-spec.ts",
          symbol: "LINK_END_MOVES",
        },
      ],
      rules: [
        "Safety",
        "PayableLinkKeepsHandle",
        "CheckoutHistoryConsistent",
        "Next",
      ],
      title: "A payable link keeps a handle",
      values: [
        {
          name: "created, no end evidence, age zero, target gone",
          value: "removalHistorySafe becomes FALSE.",
        },
        {
          name: "created, no end evidence, age zero, target pending",
          value: "allowed",
        },
        {
          name: "retained handle target",
          value: "pending or ending",
        },
      ],
      what: "ApplyAttempt checks the proposed target against the current age. Before native expiry, a created link with no end evidence must land on pending or ending. Safety also requires every retained handle to stay in the checkable set and requires the checkout history to match the row. Next permits a pause, so the model does not force a reply.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/square-answers.ts",
          symbol: "observePaidAnswerCleanup",
        },
        {
          path: "src/shared/db/prune.ts",
          symbol: "runDatabasePruning",
        },
      ],
      rules: [
        "AnswerSampleCoverage",
        "AnswersKeptInMargin",
        "AnswersGoneAfterMargin",
        "ObserveAnswerCleanup",
        "CheckoutState",
      ],
      title: "A report of payment does not settle the checkout",
      values: [
        {
          name: "paid reply",
          value: "The handle is gone. The local callback has not run.",
        },
        {
          name: "margin_at",
          value: "Cleanup still keeps the order at the exact deadline.",
        },
        {
          name: "margin_after",
          value: "Cleanup has removed the order.",
        },
      ],
      what: "A current checkout keeps its answers in the sealed order. The order is sealed before the link exists. The age starts when the link binds to the order. The task receives a paid refusal and deletes the handle. Cleanup keeps the order through the retry margin. After the deadline, cleanup must remove it. This second rule keeps the privacy promise: a longer retention also fails the check.",
    },
    {
      code: [
        {
          path: "src/shared/db/square-link-ends.ts",
          symbol: "applySquareLinkEndEvent",
        },
        {
          path: "src/shared/db/checkout-pending-answers.ts",
          symbol: "stagedLinkEndStatement",
        },
      ],
      rules: ["TextKeptInRetries", "TextGoneAfterHold", "ObserveReleasedText"],
      title: "Text from the released build waits for the retries after the end",
      values: [
        {
          name: "retry_at",
          value:
            "The last instant of the retries after the end. The text stays.",
        },
        {
          name: "hold_after",
          value:
            "After the retries and the payments retention. The text is gone.",
        },
      ],
      what: "A checkout from the released build staged its text beside the session when it made the link. When the task deletes the handle, the same batch writes the end that the task saw. A paid reply means that the payment came before that end, so its webhook retries stop within the retry window after it. Cleanup keeps the text through that window. After the window and the payments retention, cleanup must remove it. The abstract age counts from the bind, so each text sample carries its own flags for these two limits.",
    },
  ],
  title:
    "Keeping a Square cancel handle while a payment link can still take payment",
};
/* jscpd:ignore-end */
