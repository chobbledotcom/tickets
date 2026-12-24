import type { TlaRecord } from "#scripts/verify-models/compiler/data.ts";
import { MODEL_BY_NAME } from "#scripts/verify-models/registry.ts";
import type { CheckPhase, TraceMeanings } from "#scripts/verify-models/spec.ts";

const meaning = (value: TlaRecord[string], names?: TraceMeanings) =>
  names?.find(([known]) => known === value)?.[1] ?? JSON.stringify(value);

/** The checker reports states, not the action or a path to the start of a step. */
export const explainTrace = (
  module: string,
  phase: CheckPhase,
  vars: readonly string[],
  valueAt: (index: number, key: string) => TlaRecord[string],
): string => {
  const fields = MODEL_BY_NAME.get(module)?.trace;
  const heading =
    phase === "initial"
      ? "The initial state violates Safety."
      : "The step starts in an arbitrary safe state. The trace does not show a path from the initial state.\nBefore -> after one step (Safety fails):";
  const lines = vars.map((key) => {
    const [label, names] =
      fields && Object.hasOwn(fields, key)
        ? fields[key]!
        : ([JSON.stringify(key)] as const);
    const before = valueAt(0, key);
    const first = `${label}: ${meaning(before, names)}`;
    if (phase === "initial") return first;
    const after = valueAt(1, key);
    return before === after
      ? `${first} (unchanged)`
      : `${first} -> ${meaning(after, names)}`;
  });
  return `${heading}\n  ${lines.join(fields ? "\n  " : ", ")}`;
};
