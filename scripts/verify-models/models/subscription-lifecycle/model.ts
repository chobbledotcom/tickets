/** Subscription lifecycle evidence. No provider call or database runs at import. */

import { SubscriptionStatusSchema } from "#features/subscriptions/plan.ts";
import { once } from "#fp";
import {
  corruptOneFact,
  removeOneFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/compiler/data.ts";
import { readModel } from "#scripts/verify-models/compiler/language.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type LifecycleFacts,
  lifecycleCases,
  lifecycleScenario,
  MOVE_FIELDS,
} from "./facts.ts";
import { bindSubscriptionLifecycle } from "./language.ts";
import { subscriptionRules } from "./rules.ts";
import { lifecycleMoves, lostCancelMove } from "./run.ts";

const cases = lifecycleCases();
const rules = once(() =>
  bindSubscriptionLifecycle(readModel("SubscriptionLifecycle")),
);
export const lifecycleFacts = once(
  async (): Promise<LifecycleFacts> => ({ moves: await lifecycleMoves(cases) }),
);

type Move = LifecycleFacts["moves"][number];

const moduleFor = (moves: readonly Move[]): string =>
  tlaModule("SubscriptionLifecycleData", [
    tlaSet("Statuses", SubscriptionStatusSchema.options),
    ...subscriptionRules(rules(), tlaRecords("Moves", MOVE_FIELDS, moves)),
  ]);

export const modelData = async () => moduleFor((await lifecycleFacts()).moves);

export const missingMove = async () =>
  moduleFor(
    removeOneFact(
      (await lifecycleFacts()).moves,
      (move) => move.scenario === "check/answers/active/active/0/0",
      "No initial active check to remove.",
    ),
  );

const changedMove = (scenario: string, patch: Partial<Move>) => async () => {
  const { moves } = await lifecycleFacts();
  return moduleFor(
    corruptOneFact(
      moves,
      (move) => move.scenario === scenario,
      `Missing lifecycle move: ${scenario}`,
      patch,
    ),
  );
};

export const lostRenewal = changedMove("check/answers/active/canceled/1/0", {
  recordedAfter: 0,
});
export const duplicateRenewal = changedMove("check/answers/active/active/1/1", {
  recordedAfter: 2,
});
/** Keep the booking id and a correct result. Only the input repeats. */
export const duplicateMove = changedMove("check/answers/active/active/1/1", {
  recorded: 0,
  scenario: "check/answers/active/active/1/0",
});
export const reopened = changedMove("check/answers/canceled/canceled/0/0", {
  storedAfter: "active",
});
export const prematureEnd = changedMove("check/answers/active/active/0/0", {
  storedAfter: "canceled",
});
export const refusedChange = changedMove(
  "check/invoices-refused/active/paused/1/0",
  { storedAfter: "paused" },
);

/** Run the real owner command against a database that loses its status write. */
export const lostCancelWrite = async () => {
  const scenario = "cancel/answers/active/active/0/0";
  const sample = requireValue(
    cases.find((item) => lifecycleScenario(item) === scenario),
    "Missing owner cancel case",
  );
  const { position: _, ...observed } = await lostCancelMove(sample);
  return changedMove(scenario, observed)();
};
