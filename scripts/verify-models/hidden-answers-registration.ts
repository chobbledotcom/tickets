import { modelFrom } from "#scripts/verify-models/spec.ts";

/* jscpd:ignore-start -- static data, not code */
const HIDDEN_ANSWERS_CONTEXT = [
  "verification/ModelRules.tla",
  "scripts/verify-models/hidden-answers.ts",
  "scripts/verify-models/hidden-answers-registration.ts",
  "src/shared/db/questions/attendee-answers/at-booking.ts",
  "src/shared/db/questions/attendee-answers/hidden.ts",
] as const;
const HIDDEN_ANSWERS_CONTROLS = [
  ["a confirmed delete of a re-booked ticket", "step", "bookedDeleteData"],
  [
    "a stale confirmation deleting an edited hidden answer",
    "step",
    "staleSnapshotDeleteData",
  ],
  [
    "a cleared hidden original missing from the warning",
    "step",
    "missedHiddenWarningData",
  ],
] as const;
/* jscpd:ignore-end */

/** Register source evidence and controls without eagerly loading the producer. */
export const hiddenAnswersVerification = modelFrom(
  () => import("#scripts/verify-models/hidden-answers.ts"),
  {
    context: HIDDEN_ANSWERS_CONTEXT,
    controls: HIDDEN_ANSWERS_CONTROLS,
    data: "hiddenAnswersModelData",
    module: "HiddenAnswers",
  },
);
