import { map } from "#fp";
import {
  REVIEW_EVENTS,
  REVIEW_NODES,
  type ReviewMachineEvent,
  type ReviewSlot,
  reviewNodeOf,
} from "#payment/review-machine-spec.ts";
import {
  attemptFields,
  corruptOneFact,
  modelDataFor,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { attemptTransition } from "#shared/schema-atlas/types.ts";

/* jscpd:ignore-start -- static TLA record field type tables, not code */
const nodeFields = {
  held: "Bool",
  reason: "Str",
  seen: "Bool",
  state: "Str",
} as const;
const eventFields = {
  action: "Str",
  eventId: "Str",
  movesMoney: "Bool",
  reason: "Str",
} as const;
const reviewAttemptFields = {
  ...attemptFields,
  sameCaseId: "Bool",
  sameReason: "Bool",
} as const;
type NodeFact = TlaFact<typeof nodeFields>;
type EventFact = TlaFact<typeof eventFields>;
type Attempt = TlaFact<typeof reviewAttemptFields>;
/* jscpd:ignore-end */

const nodeFact = (slot: ReviewSlot): NodeFact => ({
  held: slot !== undefined,
  reason: slot?.reason.kind ?? "",
  seen: slot?.acknowledgedAt !== undefined,
  state:
    slot === undefined ? "none" : `${reviewNodeOf(slot)}(${slot.reason.kind})`,
});

/** Event names declare the operation and its evidence reason, not its moves. */
const eventFact = (event: ReviewMachineEvent): EventFact => {
  if (event.id === "acknowledge") {
    return {
      action: "acknowledge",
      eventId: event.id,
      movesMoney: event.movesMoney,
      reason: "",
    };
  }
  for (const action of ["open", "retire"]) {
    const prefix = `${action}_`;
    if (event.id.startsWith(prefix)) {
      return {
        action,
        eventId: event.id,
        movesMoney: event.movesMoney,
        reason: event.id.slice(prefix.length),
      };
    }
  }
  throw new Error(`Unknown review operation ${event.id}`);
};

/** Compare actual case identity and reason before abstracting the slot. */
const reviewDataFor = (corrupt: boolean): string => {
  const observed = REVIEW_NODES.flatMap((node) =>
    node.reps.flatMap((representative) =>
      REVIEW_EVENTS.map((event) => {
        const input = structuredClone(representative.state);
        const source = nodeFact(input);
        const caseId = input?.caseId;
        const reason = input?.reason.kind;
        const result = attemptTransition(event.run, input);
        const accepted = result !== null;
        const after = accepted ? result : input;
        const target = nodeFact(after);
        return {
          attempt: {
            accepted,
            eventId: event.id,
            sameCaseId: caseId === after?.caseId,
            sameReason: reason === after?.reason.kind,
            sampleTag: representative.tag,
            sourceState: source.state,
            targetState: target.state,
          } satisfies Attempt,
          source,
          target,
        };
      }),
    ),
  );
  const nodes = new Map(
    observed.flatMap(({ source, target }) => [
      [source.state, source] as const,
      [target.state, target] as const,
    ]),
  );
  const attempts = observed.map((entry) => entry.attempt);
  const events = map(eventFact)(REVIEW_EVENTS);
  const states = [...nodes.keys()];
  return tlaModule("PaymentReviewData", [
    `ReviewStates == ${tlaSet(states)}`,
    tlaRecords("ReviewNodes", nodeFields, [...nodes.values()]),
    tlaRecords("ReviewEvents", eventFields, events),
    tlaRecords(
      "ReviewAttempts",
      reviewAttemptFields,
      corrupt
        ? corruptOneFact(
            attempts,
            (attempt) => attempt.accepted && attempt.eventId === "acknowledge",
            "No review acknowledgement is available to corrupt.",
            (attempt) => ({ ...attempt, sameCaseId: false }),
          )
        : attempts,
    ),
  ]);
};

export const reviewModelData = modelDataFor(bindFirst(reviewDataFor)(false));

/** An acknowledgement replaces the case that it must preserve. */
export const corruptReviewData = modelDataFor(bindFirst(reviewDataFor)(true));
