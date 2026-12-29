import { join } from "@std/path";
import * as v from "valibot";
import type { ModelCheck } from "#scripts/verify-models/runner/jobs.ts";
import { tlaScalar } from "#scripts/verify-models/scalars.ts";
import {
  CHECK_PHASES,
  type CheckPhase,
  controlEvidence,
} from "#scripts/verify-models/spec.ts";
import { parseJson } from "#shared/validation/parse.ts";
import type { explainTrace } from "./trace.ts";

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

/** The pinned Apalache release uses exit 12 for property violations, not just invariants. */
const reportsViolation = (result: CheckerResult, phase: CheckPhase) => {
  const { length } = CHECK_PHASES[phase];
  const violated = new RegExp(
    `State ${length}: state invariant [0-9]+ violated\\.`,
  );
  return (
    result.code === 12 &&
    violated.test(result.output) &&
    /Check the trace in: .*violation1\.itf\.json/.test(result.output)
  );
};

export const checkLabel = (check: ModelCheck) => {
  const name =
    check.kind === "proof"
      ? CHECK_PHASES[check.phase].name
      : `${check.name} counterexample`;
  return `${check.module}: ${name}`;
};

const proofFailure = (check: ModelCheck, result: CheckerResult, detail = "") =>
  `${checkLabel(check)} failed. Read ${check.directory}.\n${detail}${result.output}`;

const readTrace = async (
  file: string,
  check: ModelCheck,
  result: CheckerResult,
) => {
  try {
    return parseJson(traceSchema, await Deno.readTextFile(file));
  } catch (cause) {
    const name = check.kind === "control" ? check.name : checkLabel(check);
    const message = `Cannot read the ITF trace for ${name}. Read ${file}.`;
    throw new Error(
      check.kind === "control"
        ? `${message}\n${result.output}`
        : proofFailure(check, result, `${message}\n`),
      { cause },
    );
  }
};

const needsTrace = (result: CheckerResult, check: ModelCheck) => {
  const { directory, phase } = check;
  if (check.kind === "control") controlEvidence(check);
  if (result.code === 0) {
    if (check.kind === "proof") return false;
    throw new Error(
      `The checker accepted ${check.name}. Read the artifacts in ${directory}.`,
    );
  }
  if (!reportsViolation(result, phase)) {
    if (check.kind === "proof") throw new Error(proofFailure(check, result));
    throw new Error(
      `The checker produced no invariant violation and trace for ${check.name}. Read ${directory}.\n${result.output}`,
    );
  }
  return true;
};

/** The report describes the evidence. Only this module decides whether to accept it. */
export const verdictReader =
  (explain: typeof explainTrace) =>
  async (result: CheckerResult, check: ModelCheck): Promise<void> => {
    if (!needsTrace(result, check)) return;
    const { directory, module, phase } = check;
    const file = join(directory, "artifacts", "violation1.itf.json");
    const { states, vars } = await readTrace(file, check, result);
    const complete =
      vars.length > 0 &&
      states.length === CHECK_PHASES[phase].length + 1 &&
      states.every((state, index) => state["#meta"].index === index);
    const valueAt = (index: number, key: string) => states[index]![key]!;
    const matched =
      check.kind === "control" &&
      complete &&
      check.witnesses.some((expected) =>
        expected.every((pattern, index) =>
          Object.entries(pattern).every(
            ([key, value]) =>
              vars.includes(key) && valueAt(index, key) === value,
          ),
        ),
      );
    const detail = complete
      ? explain(module, phase, vars, valueAt)
      : `The trace does not match the ${phase} check.`;
    if (check.kind === "proof") {
      throw new Error(proofFailure(check, result, `${detail}\n`));
    }
    if (!matched) {
      throw new Error(
        `The trace does not show ${check.name}. Read ${file}.\n${detail}\n${result.output}`,
      );
    }
    console.log(
      `Expected counterexample for ${module}: ${check.name}.\n${detail}`,
    );
  };
