import { join } from "@std/path";
import { once } from "#fp";
import type { ModelDataSource } from "#scripts/verify-models/compiler/data.ts";
import {
  CHECK_PHASES,
  type CheckPhase,
  type ControlEvidence,
  controlEvidence,
  type ModelControl,
} from "#scripts/verify-models/spec.ts";

export type ModelCheck = {
  readonly directory: string;
  readonly module: string;
} & (
  | { readonly kind: "proof"; readonly phase: CheckPhase }
  | ({ readonly kind: "control" } & ControlEvidence)
);

export type VerificationJob = {
  readonly model: string;
  readonly checks: (work: string) => ModelCheck[];
  readonly prepare: (work: string) => Promise<void>;
};

/** The checker command. */
export const CHECKER = "apalache-mc";

/** The pinned Apalache release version. Held in sync with devenv.nix by
 *  test/scripts/ci/setup-model-tools.test.ts. */
export const APALACHE_VERSION = "0.62.1";

/** Each producer needs its own garbage collector flag. */
export const prepareArgs = (module: string, work: string): string[] => [
  "run",
  "--v8-flags=--expose-gc",
  "-A",
  "scripts/verify-models.ts",
  "--prepare",
  module,
  work,
];

/** The checker arguments that decide a verdict. */
export const checkArgs = (check: ModelCheck): string[] => {
  const phase = CHECK_PHASES[check.phase];
  return [
    "check",
    `--init=${phase.init}`,
    "--next=Next",
    "--inv=Safety",
    "--run-dir=artifacts",
    `--length=${phase.length}`,
    `${check.module}.tla`,
  ];
};

type ModuleSource = {
  readonly content: string;
  readonly module: string;
};

export type VariantPlan = {
  readonly module: string;
  readonly data: ModelDataSource;
  readonly controls: readonly ModelControl[];
};

type Variant = {
  readonly check: ModelCheck;
  readonly data: ModelDataSource;
};

/** The two proofs share the clean facts. Each control supplies its own facts. */
const variants = (plan: VariantPlan, work: string): Variant[] => {
  const { module } = plan;
  const root = join(work, module);
  const clean = once(plan.data);
  const proofs = (["initial", "step"] as const).map(
    (phase): Variant => ({
      check: { directory: join(root, phase), kind: "proof", module, phase },
      data: clean,
    }),
  );
  const faults = plan.controls.map(
    ({ data, ...evidence }, index): Variant => ({
      check: {
        ...controlEvidence(evidence),
        directory: join(root, `control-${index + 1}`),
        kind: "control",
        module,
      },
      data,
    }),
  );
  return [...proofs, ...faults];
};

export const variantChecks = (plan: VariantPlan, work: string): ModelCheck[] =>
  variants(plan, work).map(({ check }) => check);

/** Database producers cannot overlap. A fresh directory prevents stale traces. */
export const prepareVariants = async (
  plan: VariantPlan,
  work: string,
  sources: (data: string) => readonly ModuleSource[],
): Promise<void> => {
  await Deno.mkdir(join(work, plan.module), { recursive: true });
  for (const { check, data } of variants(plan, work)) {
    await Deno.mkdir(check.directory);
    const facts = await data();
    for (const source of sources(facts)) {
      await Deno.writeTextFile(
        join(check.directory, `${source.module}.tla`),
        source.content,
      );
    }
    await Deno.writeTextFile(
      join(check.directory, `${plan.module}Data.tla`),
      facts,
    );
  }
};

export const modelJob = (
  plan: VariantPlan,
  helpers: readonly string[],
  sourceDirectory: string,
): VerificationJob => ({
  checks: (work) => variantChecks(plan, work),
  model: plan.module,
  prepare: async (work) => {
    const sources = await Promise.all(
      [...helpers, plan.module].map(async (module) => ({
        content: await Deno.readTextFile(
          join(sourceDirectory, `${module}.tla`),
        ),
        module,
      })),
    );
    await prepareVariants(plan, work, () => sources);
  },
});
