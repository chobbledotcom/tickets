import { join } from "@std/path";
import * as v from "valibot";
import type { ModelCheck } from "#scripts/verify-models/jobs.ts";
import { tlaScalar } from "#scripts/verify-models/scalars.ts";
import {
  CHECK_PHASES,
  type ControlEvidence,
  controlEvidence,
} from "#scripts/verify-models/spec.ts";
import { parseJson } from "#shared/validation/parse.ts";

export type CheckerResult = {
  readonly code: number;
  readonly output: string;
};

const scalar = v.pipe(
  v.union([
    v.boolean(),
    v.string(),
    v.pipe(
      v.strictObject({ "#bigint": v.pipe(v.string(), v.regex(/^-?\d+$/)) }),
      v.transform((value) => Number(value["#bigint"])),
    ),
  ]),
  tlaScalar,
);
const traceSchema = v.pipe(
  v.object({
    "#meta": v.object({ format: v.literal("ITF") }),
    states: v.array(
      v.objectWithRest(
        { "#meta": v.object({ index: v.pipe(v.number(), v.safeInteger()) }) },
        scalar,
      ),
    ),
    vars: v.array(v.string()),
  }),
  v.check(({ vars, states }) =>
    vars.every(
      (key) =>
        key !== "#meta" && states.every((state) => Object.hasOwn(state, key)),
    ),
  ),
);

const readTrace = async (file: string, name: string) => {
  try {
    return parseJson(traceSchema, await Deno.readTextFile(file));
  } catch (cause) {
    throw new Error(`Cannot read the ITF trace for ${name}. Read ${file}.`, {
      cause,
    });
  }
};

/** The pinned Apalache release uses exit 12 for property violations, not just invariants. */
const requireCounterexample = async (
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
  const { states, vars } = await readTrace(file, name);
  if (
    states.length !== length + 1 ||
    !states.every((state, index) => state["#meta"].index === index) ||
    !witnesses.some((expected) =>
      expected.every((pattern, index) =>
        Object.entries(pattern).every(
          ([key, value]) => vars.includes(key) && states[index]![key] === value,
        ),
      ),
    )
  ) {
    throw new Error(`The trace does not show ${name}. Read ${file}.`);
  }
};

export const checkLabel = (check: ModelCheck) => {
  const name =
    check.kind === "proof"
      ? CHECK_PHASES[check.phase].name
      : `${check.name} counterexample`;
  return `${check.module}: ${name}`;
};

export const requireVerdict = async (
  result: CheckerResult,
  check: ModelCheck,
): Promise<void> => {
  if (check.kind === "control") return requireCounterexample(result, check);
  if (result.code !== 0) {
    throw new Error(
      `${checkLabel(check)} failed. Read ${check.directory}.\n${result.output}`,
    );
  }
};
