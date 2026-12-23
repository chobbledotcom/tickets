import {
  type ModelText,
  parseModel,
} from "#scripts/verify-models/compiler/language.ts";
import type { CheckPhase } from "#scripts/verify-models/spec.ts";

/** Minimal valid parsed specification for tests that construct model entries. */
export const sampleModelText = (
  module: string,
  faults: readonly (readonly [name: string, phase: CheckPhase])[] = [
    ["a bad fact", "initial"],
  ],
): ModelText =>
  parseModel(
    module,
    [
      `Model: ${module}`,
      "Assume: One value",
      "Outside: Races",
      "Domain: Values",
      "  Zero or one",
      "Initially: Start",
      "  Use zero",
      "Action: Step",
      "  Change to one",
      "Law: Outcome",
      "  Check the change",
      "Invariant: Outcome",
      "  Stay in range",
      ...faults.flatMap(([name, phase]) => [
        `Fault: ${name}`,
        phase === "initial"
          ? "  Reject the initial state"
          : "  Reject the step",
      ]),
    ].join("\n"),
  );
