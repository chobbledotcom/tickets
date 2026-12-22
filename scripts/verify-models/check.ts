import { join } from "node:path";
import * as v from "valibot";
import type { ModelCheck } from "#scripts/verify-models/jobs.ts";
import type { CheckPhase } from "#scripts/verify-models/spec.ts";

export const CHECK_PHASES: Record<
  CheckPhase,
  { init: string; length: number; name: string }
> = {
  initial: { init: "Init", length: 0, name: "initial state" },
  step: { init: "Safety", length: 1, name: "unrestricted safety step" },
};

export type CheckerResult = {
  readonly code: number;
  readonly output: string;
};

const scalar = v.union([
  v.boolean(),
  v.string(),
  v.pipe(
    v.object({ "#bigint": v.pipe(v.string(), v.regex(/^-?\d+$/)) }),
    v.transform((value) => Number(value["#bigint"])),
    v.safeInteger(),
  ),
]);
const traceSchema = v.object({
  "#meta": v.object({ format: v.literal("ITF") }),
  states: v.array(v.looseObject({ "#meta": v.object({ index: v.number() }) })),
  vars: v.array(v.string()),
});

/** The pinned Apalache release uses exit 12 for property violations, not just invariants. */
export const requireCounterexample = async (
  result: CheckerResult,
  check: Extract<ModelCheck, { kind: "control" }>,
): Promise<void> => {
  const { directory, name, phase, witnesses } = check;
  if (result.code === 0) {
    throw new Error(
      `The checker accepted ${name}. Read the artifacts in ${directory}.`,
    );
  }
  const { length } = CHECK_PHASES[phase];
  const violated = new RegExp(
    `State ${length}: state invariant [0-9]+ violated\\.`,
  );
  if (
    result.code !== 12 ||
    !violated.test(result.output) ||
    !/Check the trace in: .*violation1\.itf\.json/.test(result.output)
  ) {
    throw new Error(
      `The checker produced no invariant violation and trace for ${name}. Read ${directory}.\n${result.output}`,
    );
  }
  const file = join(directory, "artifacts", "violation1.itf.json");
  const { vars, states } = v.parse(
    traceSchema,
    JSON.parse(await Deno.readTextFile(file)),
  );
  const rows = states.map((state) =>
    Object.fromEntries(vars.map((key) => [key, v.parse(scalar, state[key])])),
  );
  const matches = witnesses.some(
    (expected) =>
      expected.length === states.length &&
      expected.every(
        (pattern, index) =>
          Object.keys(pattern).length > 0 &&
          Object.entries(pattern).every(
            ([key, value]) => rows[index]![key] === value,
          ),
      ),
  );
  if (
    !matches ||
    states.length !== length + 1 ||
    !states.every((state, index) => state["#meta"].index === index)
  ) {
    throw new Error(`The trace does not show ${name}. Read ${file}.`);
  }
};
