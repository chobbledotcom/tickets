import { map } from "#fp";
import {
  LINK_END_CHECKABLE_NODES,
  LINK_END_EVENTS,
  LINK_END_MOVES,
  LINK_END_NODES,
  SquareLinkEndStateSchema,
} from "#payment/square-link-end-machine-spec.ts";
import {
  collectMachineFacts,
  representativeFields,
} from "#scripts/verify-models/attempt.ts";
import {
  attemptFields,
  corruptOneFact,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import {
  type AnswerFault,
  corruptAnswerFact,
  observePaidAnswerCleanup,
  orderFields,
  releasedTextFields,
} from "#scripts/verify-models/square-answers.ts";
import type { FetchResult } from "#shared/fetch.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { WEBHOOK_RETRY_WINDOW_DAYS } from "#shared/limits.ts";
import { movesIn } from "#shared/schema-atlas/machine-spec.ts";
import {
  SQUARE_LINK_RETENTION_MS,
  SQUARE_NATIVE_LIFETIME_MS,
} from "#shared/square/limits.ts";
import { squareLinkEndEventOf } from "#shared/square/link-end.ts";
import { DAY_MS } from "#shared/time-constants.ts";

const linkRepresentativeFields = {
  ...representativeFields,
  storedState: "Str",
} as const;
const eventFields = {
  eventId: "Str",
  kind: "Str",
  movesMoney: "Bool",
} as const;
/* jscpd:ignore-start -- static TLA record field type tables, not code */
const replyFields = {
  eventId: "Str",
  expectedEvidence: "Str",
  sampleTag: "Str",
} as const;
const ageFields = {
  ageState: "Str",
  mayPay: "Bool",
  prunable: "Bool",
  requiredMarginElapsed: "Bool",
} as const;
const ageMoveFields = { sourceAge: "Str", targetAge: "Str" } as const;
/* jscpd:ignore-end */

type ReplyWitness = readonly [
  sampleTag: string,
  expectedEvidence: "none" | "cancelled" | "missing" | "paid",
  status: number,
  text: string,
];

const paidReply: ReplyWitness = [
  "paid",
  "paid",
  409,
  '{"errors":[{"code":"ORDER_NOT_OPEN","detail":"Order has a PAID payment"}]}',
];

const toFetchResult = ([, , status, text]: ReplyWitness): FetchResult => ({
  headers: new Headers(),
  ok: status >= 200 && status < 300,
  status,
  text,
});

// Expected provider evidence must not be derived from the classifier's answer.
const replyWitnesses: readonly ReplyWitness[] = [
  ["cancelled", "cancelled", 200, '{"cancelled_order_id":"order"}'],
  ["missing", "missing", 404, '{"errors":[]}'],
  [
    "completed",
    "paid",
    400,
    '{"errors":[{"code":"BAD_REQUEST","detail":"Order is COMPLETED and cannot be canceled"}]}',
  ],
  paidReply,
  ["success_without_id", "none", 200, '{"id":"link"}'],
  ["unreadable", "none", 200, "not json"],
  [
    "unpaid",
    "none",
    400,
    '{"errors":[{"code":"BAD_REQUEST","detail":"Order is UNPAID and cannot be canceled"}]}',
  ],
  [
    "unrelated_failure",
    "none",
    400,
    '{"errors":[{"code":"INVALID_VALUE","detail":"The field is wrong"}]}',
  ],
];
const declared = movesIn(LINK_END_MOVES);

type SquareFault =
  | "none"
  | "lost_handle"
  | "lost_answers"
  | "kept_answers"
  | "lost_text"
  | "kept_text";

/* jscpd:ignore-start -- static data, not code */
const ANSWER_FAULTS: Record<SquareFault, AnswerFault | null> = {
  kept_answers: ["orders", "margin_after", true],
  kept_text: ["texts", "hold_after", true],
  lost_answers: ["orders", "margin_at", false],
  lost_handle: null,
  lost_text: ["texts", "retry_at", false],
  none: null,
};
/* jscpd:ignore-end */

const squareDataFor = async (fault: SquareFault): Promise<string> => {
  const facts = collectMachineFacts(
    LINK_END_NODES,
    LINK_END_EVENTS,
    declared,
    (state) => ({ storedState: state.state }),
    (representative, event, target): TlaFact<typeof attemptFields> => ({
      accepted: target !== null,
      eventId: event.id,
      sampleTag: representative.tag,
      sourceState: representative.state.state,
      targetState: target === null ? representative.state.state : target.state,
    }),
  );
  const replyFacts = map(
    (witness: ReplyWitness): TlaFact<typeof replyFields> => {
      const [sampleTag, expectedEvidence] = witness;
      return {
        eventId: squareLinkEndEventOf(toFetchResult(witness)),
        expectedEvidence,
        sampleTag,
      };
    },
  )(replyWitnesses);

  // The required margin is independent of the actual retention cutoff.
  const expectedMargin =
    SQUARE_NATIVE_LIFETIME_MS + WEBHOOK_RETRY_WINDOW_DAYS * DAY_MS;
  const ages = [
    { ageState: "zero", milliseconds: 0 },
    { ageState: "native_before", milliseconds: SQUARE_NATIVE_LIFETIME_MS - 1 },
    { ageState: "native_at", milliseconds: SQUARE_NATIVE_LIFETIME_MS },
    { ageState: "native_after", milliseconds: SQUARE_NATIVE_LIFETIME_MS + 1 },
    {
      ageState: "retention_before",
      milliseconds: SQUARE_LINK_RETENTION_MS - 1,
    },
    { ageState: "retention_at", milliseconds: SQUARE_LINK_RETENTION_MS },
    { ageState: "retention_after", milliseconds: SQUARE_LINK_RETENTION_MS + 1 },
    { ageState: "margin_before", milliseconds: expectedMargin - 1 },
    { ageState: "margin_at", milliseconds: expectedMargin },
    { ageState: "margin_after", milliseconds: expectedMargin + 1 },
  ];
  const ageFacts = map(
    (age: (typeof ages)[number]): TlaFact<typeof ageFields> => ({
      ageState: age.ageState,
      mayPay: age.milliseconds < SQUARE_NATIVE_LIFETIME_MS,
      prunable: age.milliseconds > SQUARE_LINK_RETENTION_MS,
      requiredMarginElapsed: age.milliseconds > expectedMargin,
    }),
  )(ages);
  const ageMoves: TlaFact<typeof ageMoveFields>[] = [];
  for (const source of ages) {
    for (const target of ages) {
      if (source.milliseconds <= target.milliseconds) {
        ageMoves.push({
          sourceAge: source.ageState,
          targetAge: target.ageState,
        });
      }
    }
  }
  const events = map(
    (event: (typeof LINK_END_EVENTS)[number]): TlaFact<typeof eventFields> => ({
      eventId: event.id,
      kind: event.kind,
      movesMoney: event.movesMoney,
    }),
  )(LINK_END_EVENTS);
  const answerAges = ages.filter(({ ageState }) =>
    ["native_before", "margin_at", "margin_after"].includes(ageState),
  );
  const answers = await observePaidAnswerCleanup(
    toFetchResult(paidReply),
    answerAges,
  );
  const answerFault = ANSWER_FAULTS[fault];
  const { orders, texts } =
    answerFault === null ? answers : corruptAnswerFact(answers, answerFault);
  return tlaModule("SquareLinkEndData", [
    `LinkStates == ${tlaSet(map((node: (typeof LINK_END_NODES)[number]) => node.id)(LINK_END_NODES))}`,
    `HandleStates == ${tlaSet(SquareLinkEndStateSchema.options)}`,
    `CheckableStates == ${tlaSet(LINK_END_CHECKABLE_NODES)}`,
    tlaRecords(
      "LinkRepresentatives",
      linkRepresentativeFields,
      facts.representatives,
    ),
    tlaRecords("LinkEvents", eventFields, events),
    tlaRecords(
      "LinkAttempts",
      attemptFields,
      fault === "lost_handle"
        ? corruptOneFact(
            facts.attempts,
            (attempt) =>
              attempt.sourceState === "pending" &&
              attempt.eventId === "claim_due",
            "No pending Square claim is available to corrupt.",
            (attempt) => ({ ...attempt, accepted: true, targetState: "gone" }),
          )
        : facts.attempts,
    ),
    tlaRecords("ReplyFacts", replyFields, replyFacts),
    `AgeStates == ${tlaSet(map((age: (typeof ages)[number]) => age.ageState)(ages))}`,
    'AgeStart == "zero"',
    tlaRecords("AgeFacts", ageFields, ageFacts),
    tlaRecords("AgeMoves", ageMoveFields, ageMoves),
    tlaRecords("PaidOrderFacts", orderFields, orders),
    tlaRecords("ReleasedTextFacts", releasedTextFields, texts),
  ]);
};

/* jscpd:ignore-start -- bound fault-mode model data exports */
const dataWith = bindFirst(squareDataFor);

export const squareModelData = dataWith("none");

/** A payable link loses its cancellation handle without conclusive evidence. */
export const corruptSquareData = dataWith("lost_handle");

export const earlyAnswerPruneData = dataWith("lost_answers");

/** Cleanup keeps paid answers past the Square retry deadline. */
export const lateAnswerPruneData = dataWith("kept_answers");

/** Cleanup loses released text inside the retries after the observed end. */
export const earlyTextPruneData = dataWith("lost_text");

/** Cleanup keeps released text after its retries and payments retention. */
export const lateTextPruneData = dataWith("kept_text");
/* jscpd:ignore-end */
