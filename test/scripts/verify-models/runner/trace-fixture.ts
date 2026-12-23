import { join } from "@std/path";
import type { ModelCheck } from "#scripts/verify-models/runner/jobs.ts";

export const control = (directory: string) =>
  ({
    directory,
    kind: "control",
    module: "Payments",
    name: "lost money",
    phase: "step",
    witnesses: [[{ cash: 1 }, { cash: 0, paid: true }]],
  }) as const satisfies ModelCheck;

export const report = {
  code: 12,
  output:
    "Check the trace in: artifacts/violation1.tla, artifacts/violation1.itf.json\nState 1: state invariant 3 violated.",
};

export const initialReport = {
  ...report,
  output: report.output.replace("State 1", "State 0"),
};

export const one = { "#bigint": "1" };
export const zero = { "#bigint": "0" };

export const trace = (states: readonly object[], vars = ["cash", "paid"]) =>
  JSON.stringify({
    "#meta": { format: "ITF" },
    states: states.map((state, index) => ({
      "#meta": { index },
      ...state,
    })),
    vars,
  });

export const saveTrace = async (
  dir: string,
  first: object,
  ...rest: object[]
) => {
  const artifacts = join(dir, "artifacts");
  await Deno.mkdir(artifacts);
  const file = join(artifacts, "violation1.itf.json");
  await Deno.writeTextFile(file, trace([first, ...rest], Object.keys(first)));
  return file;
};
