import { join } from "@std/path";
import type { ModelDataSource } from "#scripts/verify-models/compiler/data.ts";
import { verificationCommand } from "#scripts/verify-models/runner/runners.ts";
import type {
  ModelControl,
  VerificationModule,
} from "#scripts/verify-models/spec.ts";
import { sampleModelText } from "#test/scripts/verify-models/support/sample-model.ts";

/** A planned check from its module, directory name, kind, phase, and the name
 * of its control. A proof has no name. */
export type PlannedRow = readonly [
  module: string,
  variant: string,
  kind: string,
  phase: string,
  name?: string,
];

export const plannedIn = (work: string, rows: readonly PlannedRow[]) =>
  rows.map(([module, variant, kind, phase, name]) => ({
    directory: join(work, module, variant),
    kind,
    module,
    phase,
    ...(name === undefined ? {} : { name }),
    ...(kind === "control"
      ? {
          witnesses:
            phase === "step" ? [[{ cash: 1 }, { cash: 0 }]] : [[{ cash: 0 }]],
        }
      : {}),
  }));

export const modelWith = (
  module: string,
  data: ModelDataSource,
  controls: readonly [ModelDataSource, ...ModelDataSource[]],
): VerificationModule => {
  const control = (source: ModelDataSource, index: number): ModelControl => ({
    data: source,
    name: `corrupt state ${index + 1}`,
    phase: "initial",
    witnesses: [[{ cash: 0 }]],
  });
  const [first, ...rest] = controls;
  const list: readonly [ModelControl, ...ModelControl[]] = [
    control(first, 0),
    ...rest.map((source, index) => control(source, index + 1)),
  ];
  return {
    context: [],
    controls: list,
    data,
    kind: "model",
    module,
    text: sampleModelText(
      module,
      list.map(({ name, phase }) => [name, phase] as const),
    ),
  };
};

export const checkJobs = (
  modules: readonly VerificationModule[],
  ...args: string[]
) => {
  const command = verificationCommand(modules, "/sources", args);
  if (command.kind !== "check") throw new Error("Expected a check command.");
  return command.jobs;
};
