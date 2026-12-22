import { join } from "node:path";
import * as v from "valibot";
import {
  CHECK_PHASES,
  type ControlEvidence,
  controlEvidence,
} from "#scripts/verify-models/spec.ts";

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

const readTrace = async (file: string, name: string) => {
  try {
    const { vars, states } = v.parse(
      traceSchema,
      JSON.parse(await Deno.readTextFile(file)),
    );
    return states.map((state) => ({
      index: state["#meta"].index,
      values: Object.fromEntries(
        vars.map((key) => [key, v.parse(scalar, state[key])]),
      ),
    }));
  } catch (cause) {
    throw new Error(`Cannot read the ITF trace for ${name}. Read ${file}.`, {
      cause,
    });
  }
};

/** The pinned Apalache release uses exit 12 for property violations, not just invariants. */
export const requireCounterexample = async (
  result: CheckerResult,
  check: ControlEvidence & { readonly directory: string },
): Promise<void> => {
  const { directory } = check;
  const { name, phase, witnesses } = controlEvidence(check);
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
  const states = await readTrace(file, name);
  if (
    states.length !== length + 1 ||
    !states.every((state, index) => state.index === index) ||
    !witnesses.some((expected) =>
      expected.every((pattern, index) =>
        Object.entries(pattern).every(
          ([key, value]) => states[index]!.values[key] === value,
        ),
      ),
    )
  ) {
    throw new Error(`The trace does not show ${name}. Read ${file}.`);
  }
};
